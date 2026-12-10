// Deterministic checks: the baseline is unambiguous, change requests are consistent,
// and (in CI) a diff only changes normative content through approved, promoted drafts.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { CHANGE_STATES, OPTIONAL_KIND_PREFIXES, PATHS, isNormativePath, loadBaseline, loadComponents, loadModels, parseGovernance } from "./config.mjs";
import { FEATURE_MAP_SECTIONS, buildIndex, featureMap, isActive } from "./docs.mjs";
import { CHANGE_TYPES, CRITERION_FORMAT, acceptedFingerprints, changeCriteria, changeScope, listChanges, openQuestions } from "./changes.mjs";
import { matchAny } from "./glob.mjs";
import { commitMessages, currentBranch, diffNumstat, git, isGitRepo, lsFiles, mergeBase, showFile } from "./git.mjs";
import { parseModelRef } from "./policy.mjs";
import { invalidEscalationPatterns } from "./escalation.mjs";
import { checkFiles, formatViolation, loadRules, ruleCoverage, validateRules } from "./archrules.mjs";
import { CODE_EXT, assessDocumentation, isGovernedImplementation } from "./docsplan.mjs";
import { suppressionsAdded } from "./garden.mjs";
import { trustReport } from "./trust.mjs";
import { parseFrontmatter } from "./frontmatter.mjs";
import { replayTimeoutSeconds, runReplay } from "./replay.mjs";
import { contentSha256, fileSha256, parseJsonc } from "./util.mjs";

class Report {
  constructor() {
    this.errors = [];
    this.warnings = [];
    this.notes = [];
  }
  error(code, message, extra = {}) {
    this.errors.push({ code, message, ...extra });
  }
  warn(code, message, extra = {}) {
    this.warnings.push({ code, message, ...extra });
  }
  note(code, message, extra = {}) {
    this.notes.push({ code, message, ...extra });
  }
  get ok() {
    return this.errors.length === 0;
  }
}

/** What still keeps a proposed change request from being approved: shown early, as warnings, to whoever is writing it. */
function checkProposed(r, gov, cr) {
  const where = `${cr.relDir}/change.md`;
  const designed = cr.meta.type !== "patch";
  if (gov.change_control?.require_acceptance !== false) {
    const { criteria, problems } = changeCriteria(cr);
    if (problems.length) r.warn("CR_ACCEPTANCE_MALFORMED", `${cr.id}: malformed acceptance criteria in ${where} (${problems.join("; ")})`);
    else if (!criteria.length && designed) r.warn("CR_ACCEPTANCE_MISSING", `${cr.id} has no acceptance criteria and cannot be approved yet; add lines like ${CRITERION_FORMAT} to ${where}`);
  }
  if (gov.change_control?.require_scope !== false && designed && !changeScope(cr.meta).length) {
    r.warn("CR_SCOPE_MISSING", `${cr.id} lists no "scope" in the front matter of ${where} and cannot be approved yet`);
  }
  const questions = openQuestions(cr.meta);
  if (questions.length) r.warn("CR_OPEN_QUESTIONS", `${cr.id} has ${questions.length} open question(s) the human must answer before approval: ${questions.join(" | ")}`);
}

/**
 * The feature map is advice for agents that verify the running app, so its problems are warnings (tolerated in
 * strict mode). Silent for projects that use neither a feature map directory nor a control CLI.
 */
function checkFeatureMap(r, root, gov, items) {
  const map = featureMap(root, gov);
  if (!map.used) return;
  const journeys = [...items.values()].filter((i) => i.kind === "user-journey");
  const covered = new Set(map.entries.map((e) => e.journey).filter(Boolean));
  for (const uj of journeys.filter((i) => i.status === "accepted" && !covered.has(i.id))) {
    r.warn("FEATURE_MAP_MISSING", `${uj.id} (${uj.title}) has no feature map entry in ${map.dir}/: add ${map.dir}/${uj.id}-<slug>.md with the sections ${FEATURE_MAP_SECTIONS.map((s) => `"## ${s}"`).join(", ")} (skill engineering-verify)`, { file: uj.file });
  }
  for (const e of map.entries) {
    const item = e.journey ? items.get(e.journey) : null;
    if (!e.journey) r.warn("FEATURE_MAP_UNKNOWN_JOURNEY", `${e.file} names no user journey: put the UJ-n in its first heading ("# UJ-1: …") or in its front matter ("journey: UJ-1")`, { file: e.file });
    else if (!item) r.warn("FEATURE_MAP_UNKNOWN_JOURNEY", `${e.file} describes ${e.journey}, which is not in the baseline: rename it after an existing journey or delete it`, { file: e.file });
    else if (!isActive(item)) r.warn("FEATURE_MAP_UNKNOWN_JOURNEY", `${e.file} describes ${e.journey}, which is ${item.status}${item.supersededBy.length ? ` by ${item.supersededBy.join(", ")}` : ""}: move what still applies to the current journey and delete it`, { file: e.file });
    if (e.missing.length) r.warn("FEATURE_MAP_INCOMPLETE", `${e.file} lacks ${e.missing.map((s) => `"## ${s}"`).join(", ")}`, { file: e.file });
  }
}

/** Structural verification of the working tree. */
export function verifyProject(root, gov, { strict = false } = {}) {
  const r = new Report();
  const index = buildIndex(root, gov);
  for (const e of index.errors) r.error(e.code, e.message, { file: e.file });
  for (const w of index.warnings) r.warn(w.code, w.message);
  const { items } = index;
  const changes = listChanges(root, gov);
  const changeIds = new Set(changes.map((c) => c.id));
  // User journeys and spine decisions the project keeps in a form the index does not read are not checked.
  const undefinedKinds = new Set(OPTIONAL_KIND_PREFIXES.filter((p) => ![...items.keys()].some((id) => id.startsWith(`${p}-`))));

  for (const item of items.values()) {
    if (item.status === "superseded") {
      if (!item.supersededBy.length) r.error("SUPERSEDED_WITHOUT_SUCCESSOR", `${item.id} is superseded but names no successor ("Superseded-by:")`, { file: item.file });
      for (const succ of item.supersededBy) {
        const s = items.get(succ);
        if (!s) r.error("UNKNOWN_SUCCESSOR", `${item.id} is superseded by unknown ${succ}`, { file: item.file });
        else if (!isActive(s)) r.error("INACTIVE_SUCCESSOR", `${item.id} is superseded by ${succ}, which is itself ${s.status}`, { file: item.file });
        else if (item.kind === "decision" && !s.supersedes.includes(item.id)) {
          r.warn("ONE_WAY_SUPERSESSION", `${succ} should list ${item.id} in "supersedes"`, { file: s.file });
        }
      }
    }
    if (item.kind === "decision" && !path.basename(item.file).startsWith(item.id)) {
      r.warn("ADR_FILENAME", `${item.file} should be named after its id (${item.id}-...)`, { file: item.file });
    }
    if (!isActive(item)) continue;
    for (const ref of item.refs) {
      if (ref.startsWith("CR-")) {
        if (!changeIds.has(ref)) r.warn("UNKNOWN_CHANGE_REF", `${item.id} references unknown change request ${ref}`, { file: item.file });
        continue;
      }
      const target = items.get(ref);
      if (!target && undefinedKinds.has(ref.split("-")[0])) continue;
      if (!target) r.error("UNKNOWN_REF", `${item.id} references ${ref}, which is not defined in the baseline`, { file: item.file, line: item.line });
      else if (!isActive(target) && !item.supersedes.includes(ref)) {
        r.error("STALE_REF", `${item.id} (active) depends on ${ref}, which is ${target.status}${target.supersededBy.length ? ` → use ${target.supersededBy.join(", ")}` : ""}`, { file: item.file, line: item.line });
      }
    }
  }

  // Components / traceability.
  for (const c of index.components.components) {
    if (!c.id) r.error("COMPONENT_ID", `A component in ${gov.normative.components} has no id`);
    if (!Array.isArray(c.paths) || !c.paths.length) r.warn("COMPONENT_PATHS", `Component ${c.id} has no paths`);
    for (const ref of c.refs ?? []) {
      const t = items.get(ref);
      if (!t && undefinedKinds.has(String(ref).split("-")[0])) continue;
      if (!t) r.error("UNKNOWN_REF", `Component ${c.id} references unknown ${ref}`, { file: gov.normative.components });
      else if (!isActive(t)) r.error("STALE_REF", `Component ${c.id} references ${ref}, which is ${t.status}`, { file: gov.normative.components });
    }
  }
  const inGit = isGitRepo(root);
  const tracked = inGit ? lsFiles(root) : [];
  const mode = gov.traceability?.unmapped_implementation ?? "warn";
  if (mode !== "off" && inGit) {
    const components = index.components.components;
    const globs = components.flatMap((c) => c.paths ?? []);
    // The same notion of governed code as the change-control gate, not implementation_paths alone.
    const governed = tracked.filter((f) => isGovernedImplementation(gov, f));
    const unmapped = governed.filter((f) => !matchAny(f, globs));
    if (!components.length) {
      if (governed.length && loadBaseline(root).status === "accepted") {
        r.warn("COMPONENTS_EMPTY", `${gov.normative.components} maps no component, so none of the ${governed.length} governed code file(s) is traced to the baseline (e.g. ${governed.slice(0, 3).join(", ")}); add components in a change request`);
      }
    } else if (unmapped.length) {
      const msg = `${unmapped.length} implementation file(s) are not mapped to any component in ${gov.normative.components} (e.g. ${unmapped.slice(0, 3).join(", ")})`;
      if (mode === "error") r.error("UNMAPPED_IMPLEMENTATION", msg);
      else r.warn("UNMAPPED_IMPLEMENTATION", msg);
    }
  }
  if (inGit) {
    for (const c of index.components.components) {
      const paths = Array.isArray(c.paths) ? c.paths : [];
      if (c.id && paths.length && !tracked.some((f) => matchAny(f, paths))) {
        r.warn("COMPONENT_MATCHES_NOTHING", `Component ${c.id} matches no tracked file (${paths.join(", ")}): a renamed folder, or code that does not exist yet`, { file: gov.normative.components });
      }
    }
  }

  // restricted_components: a name that is not a component protects nothing.
  const componentIds = new Set(index.components.components.map((c) => c?.id).filter(Boolean));
  const unknownRestricted = [gov.restricted_components ?? []].flat().filter((id) => !componentIds.has(id));
  if (unknownRestricted.length) {
    r.warn("RESTRICTED_COMPONENT_UNKNOWN", `restricted_components lists ${unknownRestricted.join(", ")}, not a component of ${gov.normative.components}: no path is human-only for it. Fix the name in ${PATHS.governance} (human-only)`, { file: PATHS.governance });
  }

  // Executable architecture rules.
  let rules = [];
  try {
    const doc = loadRules(root, gov);
    rules = doc.rules;
    for (const p of validateRules(doc, index)) r.error("ARCH_RULES_INVALID", p, { file: doc.file });
    if (doc.rules.length && inGit) {
      const { violations } = checkFiles(root, gov);
      for (const v of violations) r.error("ARCHITECTURE_VIOLATION", formatViolation(v), { file: v.file, line: v.line });
      // What the rules say nothing about.
      for (const c of ruleCoverage(doc, tracked, (f) => CODE_EXT.test(f))) {
        if (!c.matched) r.warn("RULE_MATCHES_NOTHING", `${c.id}: "from" matches no tracked file, so the rule checks nothing (a renamed folder, or code that does not exist yet)`, { file: doc.file });
        else if (c.unsupported.length) {
          r.warn(
            "RULE_UNSUPPORTED_FILES",
            `${c.id} covers ${c.unsupported.length} file(s) in a language the import checker does not read, so the rule is not enforced on them: ${c.unsupported.slice(0, 5).join(", ")}${c.unsupported.length > 5 ? ", …" : ""}`,
            { file: doc.file },
          );
        }
      }
    }
  } catch (error) {
    r.error("ARCH_RULES_INVALID", error.message);
  }
  // An accepted decision is either checked by a rule or explicitly left to human review.
  const ruled = new Set(rules.map((rule) => rule?.adr).filter(Boolean));
  for (const item of items.values()) {
    if (item.kind !== "decision" || item.status !== "accepted" || ruled.has(item.id) || isReviewOnly(item)) continue;
    r.warn(
      "ADR_WITHOUT_RULE",
      `${item.id} is accepted but no rule in ${gov.normative.architecture_rules ?? "the architecture rules"} references it: add a rule with "adr": "${item.id}", or mark the decision "Enforcement: review-only" (front matter "enforcement: review-only") when only a human can check it`,
      { file: item.file },
    );
  }

  // Documentation happy path for the project's current size and features.
  try {
    const a = assessDocumentation(root, gov);
    const severity = gov.documentation?.enforce === "error" ? "error" : "warn";
    if (a.grew) r.warn("DOC_LEVEL_UP", `The project grew from documentation level ${a.recorded} to ${a.level} (${a.reasons.join("; ")}). Run "agd docs" and plan the new documents.`);
    for (const d of a.missing) r[severity]("DOC_MISSING", `Missing documentation for level ${a.level}: ${d.title} (${d.why.join(", ")}) — "agd docs" explains how to create it`);
  } catch (error) {
    r.warn("DOC_ASSESS_FAILED", error.message);
  }

  // Baseline.
  const baseline = loadBaseline(root);
  if (baseline.status === "missing") r.error("NO_BASELINE", `Missing ${PATHS.baseline}`);
  else if (baseline.status !== "accepted") {
    r.warn("BASELINE_NOT_ACCEPTED", `Baseline ${baseline.version} is "${baseline.status}". Run the engineering-bootstrap skill and promote the initial change request before implementing features.`);
  }
  // The ID registry only grows: an ID accepted once stays in docs/ (superseded or deprecated, never deleted).
  for (const id of Object.keys(baseline.ids ?? {})) {
    if (!items.has(id)) r.error("ID_REMOVED", `${id} is in the accepted ID registry (${PATHS.baseline}) but no longer in the baseline; mark it superseded or deprecated instead of deleting it`);
  }
  if (inGit) {
    const committed = new Set(tracked);
    const untracked = Object.keys(acceptedFingerprints(baseline)).filter((f) => !committed.has(f) && existsSync(path.join(root, f)));
    if (untracked.length) {
      r.warn(
        "BASELINE_UNTRACKED",
        `${untracked.length} accepted baseline file(s) are not committed (e.g. ${untracked.slice(0, 3).join(", ")}). Commit the accepted baseline so reviews and CI see later changes: git add ${PATHS.baseline} ${untracked.length > 3 ? "docs/" : untracked.join(" ")} changes/approved && git commit`,
      );
    }
  }

  // Change requests.
  const seen = new Map();
  for (const cr of changes) {
    const where = `${cr.relDir}/change.md`;
    if (seen.has(cr.id)) r.error("DUPLICATE_CR", `${cr.id} exists twice: ${seen.get(cr.id)} and ${cr.relDir}`);
    seen.set(cr.id, cr.relDir);
    if (!path.basename(cr.dir).startsWith(cr.id)) r.error("CR_DIRNAME", `${where}: id ${cr.id} does not match its folder`);
    if (!CHANGE_STATES[cr.state].includes(cr.meta.status)) {
      r.error("CR_STATE_MISMATCH", `${where}: status "${cr.meta.status}" does not belong in ${cr.state}/ (expected ${CHANGE_STATES[cr.state].join(" | ")})`);
    }
    if (!CHANGE_TYPES.includes(cr.meta.type)) r.error("CR_TYPE", `${where}: type must be one of ${CHANGE_TYPES.join(", ")}`);
    if (cr.state === "approved" && !cr.meta.approved_by) r.error("CR_UNSIGNED", `${where}: approved without approved_by`);
    if (cr.state === "proposed") checkProposed(r, gov, cr);
    for (const id of [cr.meta.affects ?? []].flat()) {
      if (!items.has(id)) r.warn("CR_UNKNOWN_AFFECTS", `${cr.id} affects ${id}, which is not in the baseline (list new items under "introduces")`);
    }
    for (const d of cr.drafts.filter((x) => x !== ".gitkeep")) {
      if (!isNormativePath(gov, d)) r.error("CR_DRAFT_NOT_NORMATIVE", `${cr.id} drafts ${d}, which is not a normative path`);
      if (!(d in cr.lock)) r.error("CR_DRAFT_UNLOCKED", `${cr.id} has drafts/${d} without an entry in drafts.lock.json (use "agd change draft")`);
      else if (cr.state !== "archived" && !cr.meta.promoted_at) {
        const file = path.join(root, d);
        const current = existsSync(file) ? fileSha256(file) : null;
        if (current !== cr.lock[d].base_sha256) r.warn("CR_DRAFT_STALE", `${cr.id}: ${d} changed after it was drafted; run "agd change rebase ${cr.id}" and re-review`);
      }
    }
  }

  // Model policy.
  const models = loadModels(root);
  if (models.missing) r.warn("NO_MODEL_POLICY", `Missing ${PATHS.models}: model routing is not governed`);
  else {
    if (!["observe", "correct", "enforce"].includes(models.mode)) r.error("MODEL_MODE", `${PATHS.models}: mode must be observe | correct | enforce`);
    for (const [agent, role] of Object.entries(models.agents ?? {})) {
      if (!models.roles?.[role]) r.error("MODEL_ROLE", `${PATHS.models}: agent ${agent} maps to unknown role "${role}"`);
    }
    for (const [role, def] of Object.entries(models.roles ?? {})) {
      for (const ref of def.models ?? []) if (!parseModelRef(ref)) r.error("MODEL_REF", `${PATHS.models}: role ${role} has invalid model "${ref}" (use provider/model#variant)`);
    }
    for (const bad of invalidEscalationPatterns(models)) {
      r.error("ESCALATION_PATTERN", `${PATHS.models}: escalation.commands has an invalid regular expression "${bad.pattern}" (${bad.message}); it would never match`);
    }
  }

  const designDir = gov.bmad?.design_folder ?? gov.normative?.design_dir;
  if (designDir && gov.bmad?.enabled !== false && existsSync(path.join(root, "_bmad")) && !matchAny(`${designDir}/prd/prd.md`, gov.normative_paths)) {
    r.warn("DESIGN_NOT_NORMATIVE", `${designDir}/ (BMAD documents) is not covered by normative_paths in ${PATHS.governance}: add "docs/**" so implementation agents cannot change it`);
  }
  checkFeatureMap(r, root, gov, items);
  if ((gov.owners ?? []).some((o) => /your-github-user/.test(o))) r.warn("OWNERS_PLACEHOLDER", `${PATHS.governance}: set "owners" and .github/CODEOWNERS to real reviewers`);
  if (!existsSync(path.join(root, PATHS.policy))) r.error("NO_POLICY", `Missing ${PATHS.policy} (run "agd upgrade")`);

  if (strict) promoteWarnings(r, gov);
  return { report: r, index, changes };
}

const REVIEW_ONLY_LINE = /^\s*(?:[-*]\s*)?(?:\*\*)?enforcement(?:\*\*)?\s*:\s*(?:\*\*)?\s*review-only\b/im;

/** An ADR marked "Enforcement: review-only" (front matter key or a metadata line) expects no executable rule. */
function isReviewOnly(adr) {
  return String(adr.enforcement ?? "").startsWith("review-only") || REVIEW_ONLY_LINE.test(adr.text ?? "");
}

/**
 * Strict mode: every warning becomes an error, except the codes in `ci.tolerated_warnings` of `gov`, which
 * a healthy project legitimately carries. Mutates and returns the report.
 */
export function promoteWarnings(report, gov) {
  const tolerated = new Set(gov.ci?.tolerated_warnings ?? []);
  const kept = [];
  for (const { code, message, ...extra } of report.warnings.splice(0)) {
    if (tolerated.has(code)) kept.push({ code, message, ...extra });
    else report.errors.push({ code, message, ...extra });
  }
  report.warnings.push(...kept);
  return report;
}

/**
 * Run the human-set `ci.verification_command` from the project root, streaming its output. With `base`, the
 * command is the one in the governance of the base ref (merge base with `head`), so a pull request cannot
 * swap it; the working governance applies only when the base has none (first adoption).
 * Returns { ok, command, status, source }; `status` is null when no command is configured.
 */
export function runVerification(root, working, { base, head = "HEAD", stdio = "inherit" } = {}) {
  let gov = working;
  let source = "working tree";
  if (base) {
    const ref = mergeBase(root, base, head);
    const atBase = showFile(root, ref, PATHS.governance);
    if (atBase) {
      gov = parseGovernance(atBase.toString("utf8"), `${ref}:${PATHS.governance}`);
      source = `base ref ${base}`;
    }
  }
  const command = String(gov.ci?.verification_command ?? "").trim();
  if (!command) return { ok: true, command, status: null, source };
  const result = spawnSync(command, { cwd: root, shell: true, stdio });
  const status = result.status ?? 1;
  return { ok: status === 0, command, status, source, ...(result.error ? { error: result.error.message } : {}) };
}

function crRefsFrom(text, gov) {
  const trailer = new RegExp(`^\\s*${gov.change_control.cr_trailer}\\s*:\\s*(CR-\\d{4})`, "gim");
  return [...text.matchAll(trailer)].map((m) => m[1]);
}

function changesAt(root, gov, ref) {
  // Map CR id -> state at a git ref, read from the tree.
  const out = new Map();
  for (const state of Object.keys(CHANGE_STATES)) {
    const listing = showTreeDirs(root, ref, `${gov.changes_dir}/${state}`);
    for (const d of listing) {
      const m = /^(CR-\d{4})/.exec(d);
      if (m) out.set(m[1], state);
    }
  }
  return out;
}

/** Front matter of a change request in `state` at a git ref, or null when absent or unreadable. */
function changeMetaAt(root, gov, ref, state, id) {
  const dir = showTreeDirs(root, ref, `${gov.changes_dir}/${state}`).find((d) => d.startsWith(id));
  const text = dir ? showFile(root, ref, `${gov.changes_dir}/${state}/${dir}/change.md`) : null;
  if (!text) return null;
  try {
    return parseFrontmatter(text.toString("utf8"), `${ref}:${dir}/change.md`).data ?? null;
  } catch {
    return null;
  }
}

/** Front-matter status of an archived change request at a git ref (implemented, rejected, withdrawn), or null. */
function archivedStatus(root, gov, ref, id) {
  return changeMetaAt(root, gov, ref, "archived", id)?.status ?? null;
}

/**
 * The governance a diff is judged with: the one at the base ref, so a change cannot relax its own gate.
 * Falls back to `working` when the base has no governance.json (first adoption).
 */
function governanceAtBase(root, working, base, head, r) {
  const atBase = showFile(root, base, PATHS.governance);
  if (!atBase) return working;
  const atHead = showFile(root, head, PATHS.governance);
  if (!atHead || !atBase.equals(atHead)) {
    r.warn("GOVERNANCE_CHANGED", `${PATHS.governance} changes in this diff; the diff is judged with the governance of the base ref, and the new settings apply after it is merged (human review required)`);
  }
  return parseGovernance(atBase.toString("utf8"), `${base}:${PATHS.governance}`);
}

/**
 * Every governed implementation file must match the scope of at least one authorizing change request.
 * A change request without a scope (approved before scopes were required) authorizes everything.
 */
function checkScope(r, impl, authorizing) {
  const unscoped = authorizing.filter((a) => !a.scope.length);
  for (const a of unscoped) {
    r.warn("CR_WITHOUT_SCOPE", `${a.id} has no "scope" in its front matter, so it authorizes any implementation path; new change requests list the paths they authorize`);
  }
  if (!authorizing.length || unscoped.length) return;
  const outside = impl.filter((f) => !authorizing.some((a) => matchAny(f.path, a.scope))).map((f) => f.path);
  if (!outside.length) return;
  const shown = outside.slice(0, MAX_LISTED_FILES).join(", ");
  r.error(
    "IMPLEMENTATION_OUT_OF_SCOPE",
    `${outside.length} implementation file(s) are outside the scope of ${authorizing.map((a) => a.id).join(", ")}: ${shown}${outside.length > MAX_LISTED_FILES ? `, … (${outside.length - MAX_LISTED_FILES} more)` : ""}. Cite the change request that authorizes them, or open a new one.`,
    { files: outside },
  );
}

const MAX_LISTED_FILES = 10;


/** Commits in base..head, parents before children, as [{ sha, message, files[] }] (one git call). */
function rangeCommits(root, base, head) {
  const out = git(root, ["log", "--reverse", "--topo-order", "--no-renames", "--name-only", "--format=%x01%H%x02%B%x03", `${base}..${head}`], { allowFail: true }) ?? "";
  return out.split("\x01").filter(Boolean).map((chunk) => {
    const [sha, rest = ""] = chunk.split("\x02");
    const [message = "", names = ""] = rest.split("\x03");
    return { sha: sha.trim(), message, files: names.split("\n").map((l) => l.trim()).filter(Boolean) };
  });
}

/**
 * Same-branch flow: the first commit where `id` is approved (or archived as implemented) must be an ancestor
 * of, or equal to, every implementation commit attributed to `id`. A commit is attributed to `id` when it
 * changes implementation paths and either cites `id` or cites no change request at all (the branch name or
 * PR text then applies to it). Merge commits list no files and are skipped; their parents are in the range.
 * Returns the offending commit hashes.
 */
function implementationBeforeApproval(root, gov, commits, id) {
  let approval = null;
  for (const c of commits) {
    const state = changesAt(root, gov, c.sha).get(id);
    if (state === "approved" || (state === "archived" && archivedStatus(root, gov, c.sha, id) === "implemented")) {
      approval = c.sha;
      break;
    }
  }
  const early = [];
  for (const c of commits) {
    if (!c.files.some((f) => isGovernedImplementation(gov, f))) continue;
    const cited = crRefsFrom(c.message, gov);
    if (cited.length && !cited.includes(id)) continue;
    const ordered = approval && git(root, ["merge-base", "--is-ancestor", approval, c.sha], { allowFail: true }) !== null;
    if (!ordered) early.push(c.sha);
  }
  return early;
}

function showTreeDirs(root, ref, dir) {
  const buf = showFile(root, ref, dir);
  if (!buf) return [];
  // `git show <ref>:<dir>` prints "tree <ref>:<dir>\n\nname/\n..."
  return buf.toString("utf8").split("\n").slice(2).filter((l) => l.endsWith("/")).map((l) => l.slice(0, -1));
}

/**
 * Replayable evidence: every "criteria_replay" entry of a change request this diff closes as implemented (archived at
 * head, not at base) runs again with the control CLI of the BASE ref's governance, never the head's, so a pull request
 * can change the arguments it recorded but not the command they are given to. Runs in `root` (the checked-out head).
 */
function checkReplays(r, root, gov, base, head, stateAtBase, stateAtHead) {
  const closed = [...stateAtHead].filter(([id, state]) => state === "archived" && stateAtBase.get(id) !== "archived").map(([id]) => id).sort();
  const replays = closed.flatMap((id) => {
    const meta = changeMetaAt(root, gov, head, "archived", id);
    if (meta?.status !== "implemented") return [];
    return [meta.criteria_replay ?? []].flat().map(String).map((entry) => {
      const m = /^\s*(AC-\d+)\s*=\s*([\s\S]*)$/i.exec(entry);
      return { cr: id, criterion: m ? m[1].toUpperCase() : "?", args: m ? m[2].trim() : entry };
    });
  });
  if (!replays.length) return;
  const label = (x) => `${x.cr} ${x.criterion}`;
  if (gov.verification?.replay_in_ci === false) {
    r.note("REPLAY_SKIPPED", `verification.replay_in_ci is false: ${replays.length} recorded replay(s) not run (${replays.map(label).join(", ")})`);
    return;
  }
  const atBase = showFile(root, base, PATHS.governance);
  const baseGov = atBase ? parseGovernance(atBase.toString("utf8"), `${base}:${PATHS.governance}`) : null;
  const controlCli = String(baseGov?.verification?.control_cli ?? "").trim();
  if (!controlCli) {
    r.warn(
      "REPLAY_UNAVAILABLE",
      `${replays.length} recorded replay(s) (${replays.map(label).join(", ")}) cannot be re-run: the base ref has no verification.control_cli. Merge the governance change that sets it first, then close with --replay; or close with --evidence.`,
      { replays },
    );
    return;
  }
  const timeoutSeconds = replayTimeoutSeconds(baseGov);
  const passed = [];
  for (const x of replays) {
    let result;
    try {
      result = runReplay(root, controlCli, x.args, { timeoutSeconds });
    } catch (e) {
      result = { ok: false, command: `${controlCli} ${x.args}`, reason: e.message };
    }
    if (result.ok) passed.push(`${label(x)}: ${result.command}`);
    else r.error("REPLAY_FAILED", `The replay of ${label(x)} failed in CI. Command: ${result.command} (base ref control CLI, no shell). Result: ${result.reason}.`, { cr: x.cr, criterion: x.criterion, command: result.command });
  }
  if (passed.length) r.note("REPLAY_OK", `${passed.length} recorded replay(s) passed with the base ref's control CLI: ${passed.join("; ")}`);
}

/**
 * Change-control gate for a diff (used in CI on pull requests).
 * options: { base, head, branch, prText, crs[], governanceSource, strict }
 * The diff is judged with the governance.json of the base ref; `working` is used only when the base has none,
 * or when the caller passes governanceSource: "given" (it already resolved the governance to apply).
 */
export function verifyDiff(root, working, options = {}) {
  const r = new Report();
  const head = options.head ?? "HEAD";
  const base = mergeBase(root, options.base, head);
  const gov = options.governanceSource === "given" ? working : governanceAtBase(root, working, base, head, r);
  const files = diffNumstat(root, base, head);
  const cc = gov.change_control;

  const refs = new Set(options.crs ?? []);
  for (const id of crRefsFrom(commitMessages(root, base, head), gov)) refs.add(id);
  for (const id of crRefsFrom(options.prText ?? "", gov)) refs.add(id);
  const branch = options.branch ?? currentBranch(root) ?? "";
  const bm = new RegExp(cc.branch_pattern).exec(branch);
  if (bm) refs.add(bm[1]);

  const stateAtHead = changesAt(root, gov, head);
  const stateAtBase = changesAt(root, gov, base);

  const human = files.filter((f) => matchAny(f.path, gov.human_only_paths));
  const normative = files.filter((f) => isNormativePath(gov, f.path));
  // Added, modified and deleted files alike (numstat lists a deleted file with its removed lines).
  const impl = files.filter((f) => isGovernedImplementation(gov, f.path));
  const implLines = impl.reduce((n, f) => n + f.added + f.deleted, 0);

  if (human.length) {
    r.warn("HUMAN_ONLY_CHANGED", `Human-only paths changed (CODEOWNERS review required): ${human.map((f) => f.path).join(", ")}`);
  }

  // Lint suppressions added to governed code: visible to the reviewer (tolerated by default; see garden.suppression_patterns).
  const suppressions = suppressionsAdded(root, gov, base, head);
  if (suppressions.length) {
    const byFile = new Map();
    for (const s of suppressions) byFile.set(s.file, [...new Set([...(byFile.get(s.file) ?? []), s.pattern])]);
    const listed = [...byFile].map(([file, patterns]) => `${file} (${patterns.join(", ")})`);
    r.warn(
      "SUPPRESSION_ADDED",
      `${suppressions.length} lint suppression(s) added in ${byFile.size} file(s): ${listed.slice(0, MAX_LISTED_FILES).join(", ")}${listed.length > MAX_LISTED_FILES ? `, … (${listed.length - MAX_LISTED_FILES} more)` : ""}. Fix the cause, or justify each one to the reviewer.`,
      { files: [...byFile].map(([file, patterns]) => ({ file, patterns })) },
    );
  }

  // Code in a component agents keep getting wrong (trust < trust.solo_min): visible to the reviewer (tolerated by default).
  if (impl.length) {
    try {
      const trust = trustReport(root, gov);
      const restricted = new Map(trust.components.filter((c) => c.level === "restricted").map((c) => [c.component, c]));
      const components = loadComponents(root, gov).components.filter((c) => c?.id);
      const hits = new Map();
      for (const f of impl) {
        const id = components.find((c) => matchAny(f.path, [c.paths ?? []].flat()))?.id;
        if (id && restricted.has(id)) hits.set(id, [...(hits.get(id) ?? []), f.path]);
      }
      if (hits.size) {
        const listed = [...hits].map(([id, files]) => `${id} (trust ${restricted.get(id).trust.toFixed(2)}): ${files.slice(0, MAX_LISTED_FILES).join(", ")}${files.length > MAX_LISTED_FILES ? `, … (${files.length - MAX_LISTED_FILES} more)` : ""}`);
        r.warn(
          "TRUST_RESTRICTED_COMPONENT",
          `This diff changes code in restricted component(s), where agents' changes often needed rework (trust below trust.solo_min ${trust.settings.solo_min}): ${listed.join("; ")}. Review these files step by step; see "agd garden" for the narrowing steps.`,
          { components: [...hits].map(([component, files]) => ({ component, files })) },
        );
      }
    } catch {
      // Trust is advice for the reviewer; an unreadable components.json is reported by "agd verify".
    }
  }

  // Normative content must equal the drafts of a change request promoted in this diff.
  if (normative.length) {
    const baseBaseline = parseJsonc((showFile(root, base, PATHS.baseline) ?? Buffer.from("{}")).toString(), `${base}:${PATHS.baseline}`);
    const headBaseline = parseJsonc((showFile(root, head, PATHS.baseline) ?? Buffer.from("{}")).toString(), `${head}:${PATHS.baseline}`);
    const known = new Set((baseBaseline.history ?? []).map((h) => `${h.version}|${h.change}`));
    const promoted = (headBaseline.history ?? []).filter((h) => !known.has(`${h.version}|${h.change}`));
    if (!promoted.length) {
      r.error("NORMATIVE_WITHOUT_PROMOTION", `Baseline files changed without an approved change request: ${normative.map((f) => f.path).join(", ")}. Design changes are made inside a change request's design window ("agd change design <CR>") and accepted by a human with "agd change approve".`);
    }
    if (cc.normative_changes_must_match_drafts) {
      for (const f of normative) {
        const entry = promoted.find((h) => (h.files ?? []).includes(f.path));
        if (!entry) {
          if (promoted.length) r.error("NORMATIVE_NOT_IN_PROMOTION", `${f.path} changed but is not part of the approval of ${promoted.map((h) => h.change).join(", ")} (edited after approval: put further edits in a new change request)`);
          continue;
        }
        const state = stateAtHead.get(entry.change);
        if (!state || state === "proposed") {
          r.error("PROMOTED_CR_NOT_APPROVED", `${f.path} was promoted from ${entry.change}, which is not approved at ${head}`);
          continue;
        }
        const dirs = showTreeDirs(root, head, `${gov.changes_dir}/${state}`).filter((d) => d.startsWith(entry.change));
        const draft = dirs.length ? showFile(root, head, `${gov.changes_dir}/${state}/${dirs[0]}/drafts/${f.path}`) : null;
        const actual = showFile(root, head, f.path);
        // What the human accepted is fingerprinted at approval time: later edits are not approved.
        if (entry.sha256 && f.path in entry.sha256 && (actual ? contentSha256(actual) : null) !== entry.sha256[f.path]) {
          r.error("NORMATIVE_CHANGED_AFTER_APPROVAL", `${f.path} changed after ${entry.change} was approved; put further edits in a new change request`);
          continue;
        }
        // Direct design edits (no draft for this file) were reviewed as part of the approval itself.
        if (!draft) continue;
        if (!actual || contentSha256(draft) !== contentSha256(actual)) {
          r.error("NORMATIVE_DIFFERS_FROM_DRAFT", `${f.path} does not match the approved draft in ${entry.change}`);
        }
      }
    }
    for (const h of promoted) r.note("PROMOTED", `Baseline ${h.version} promotes ${h.change} (${(h.files ?? []).length} file(s))`);
  }

  // Implementation must be backed by an approved change request unless trivial.
  if (impl.length) {
    if (implLines <= cc.trivial_max_changed_lines) {
      r.note("TRIVIAL_IMPLEMENTATION", `${implLines} implementation line(s) changed (≤ ${cc.trivial_max_changed_lines}); no change request required`);
    } else if (!refs.size) {
      r.error(
        "IMPLEMENTATION_WITHOUT_CR",
        `${implLines} implementation lines changed in ${impl.length} file(s) without a change request. Add "${cc.cr_trailer}: CR-XXXX" to a commit or the PR description, or use a cr/CR-XXXX-... branch.`,
      );
    } else {
      const authorizing = [];
      // A change request approved on the base keeps the scope the base has: the diff cannot widen it.
      const authorize = (id, atBase, atHead) => {
        const meta = atBase === "approved" ? changeMetaAt(root, gov, base, "approved", id) : changeMetaAt(root, gov, head, atHead, id);
        authorizing.push({ id, scope: changeScope(meta) });
      };
      for (const id of refs) {
        const atHead = stateAtHead.get(id);
        const atBase = stateAtBase.get(id);
        const closedAs = atHead === "archived" ? archivedStatus(root, gov, head, id) : null;
        if (!atHead) r.error("CR_UNKNOWN", `Referenced ${id} does not exist`);
        else if (atHead === "proposed") r.error("CR_NOT_APPROVED", `Referenced ${id} is still proposed; it must be approved before implementation`);
        else if (atHead === "archived" && closedAs !== "implemented") {
          r.error("CR_NOT_APPROVED", `Referenced ${id} is ${closedAs ?? "archived without a status"}; only approved or implemented change requests authorize implementation`);
        } else if (atBase === "archived") {
          r.error("CR_CLOSED", `Referenced ${id} was already closed on the base branch and no longer authorizes implementation; open a new change request`);
        } else if (atBase === "approved") {
          r.note("CR_OK", `${id} is ${atHead}; implementation is authorized`);
          authorize(id, atBase, atHead);
        } else if (cc.require_prior_approval) {
          r.error("CR_APPROVED_IN_SAME_CHANGE", `${id} must be approved on the base branch before implementation lands (design before code)`);
        } else {
          const early = implementationBeforeApproval(root, gov, rangeCommits(root, base, head), id);
          if (early.length) {
            r.error(
              "IMPLEMENTATION_BEFORE_APPROVAL",
              `${id} is approved in this change, but implementation commit(s) ${early.map((c) => c.slice(0, 12)).join(", ")} come before the approval commit. Commit the approval first, then the implementation.`,
            );
          } else {
            r.note("CR_OK", `${id} is approved in this change before its implementation commits`);
            authorize(id, atBase, atHead);
          }
        }
      }
      checkScope(r, impl, authorizing);
    }
  }
  checkReplays(r, root, gov, base, head, stateAtBase, stateAtHead);
  // Strict mode is judged with the tolerated list of the governance the diff is judged with (the base ref's).
  if (options.strict) promoteWarnings(r, gov);
  return { report: r, base, files, refs: [...refs], implLines, governance: gov };
}
