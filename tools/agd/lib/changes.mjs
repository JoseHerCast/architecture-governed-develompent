// Change requests (CRs): the only path by which the normative baseline evolves.
//
// changes/
//   proposed/CR-0007-slug/change.md        <- agents may write here
//   proposed/CR-0007-slug/drafts/<path>    <- optional: proposed new content of normative files, when the
//   proposed/CR-0007-slug/drafts.lock.json    baseline is not edited in a design window (never both)
//   approved/...                           <- human-only (moved by `agd change approve`)
//   archived/...                           <- implemented / rejected / withdrawn
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CHANGE_STATES, PATHS, isNormativePath, loadBaseline, loadGovernance } from "./config.mjs";
import { diffRules, ruleRegistry } from "./archrules.mjs";
import { bodyHash, buildIndex, isActive } from "./docs.mjs";
import { assessDocumentation } from "./docsplan.mjs";
import { parseFrontmatter, renderFrontmatter, setFrontmatterFields } from "./frontmatter.mjs";
import { literalPrefix, matchAny } from "./glob.mjs";
import { git } from "./git.mjs";
import { AGENT_ACTOR, agentCloseProblems } from "./policy.mjs";
import { replayTimeoutSeconds, runReplay, splitArgs } from "./replay.mjs";
import { AgdError, bumpSemver, ensureDir, fileSha256, nowIso, parseJsonc, readJsonc, sha256, slugify, today, toPosix, writeJson } from "./util.mjs";

export const CHANGE_TYPES = ["patch", "feature", "structural"];
export const CHANGE_RISKS = ["low", "medium", "high"];
const CR_DIR = /^(CR-\d{4})(?:-.*)?$/;

function changesRoot(root, gov) {
  return path.join(root, gov.changes_dir ?? "changes");
}

function listFilesRel(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d)) {
      const full = path.join(d, e);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(toPosix(path.relative(dir, full)));
    }
  };
  walk(dir);
  return out.sort();
}

export function readChange(dir, state, root) {
  const file = path.join(dir, "change.md");
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  const { data } = parseFrontmatter(text, toPosix(path.relative(root, file)));
  const lockFile = path.join(dir, "drafts.lock.json");
  const drafts = listFilesRel(path.join(dir, "drafts"));
  return {
    id: data?.id ?? CR_DIR.exec(path.basename(dir))?.[1],
    state,
    dir,
    relDir: toPosix(path.relative(root, dir)),
    file,
    meta: data ?? {},
    drafts,
    lock: existsSync(lockFile) ? readJsonc(lockFile) : {},
  };
}

export function listChanges(root, gov) {
  const base = changesRoot(root, gov);
  const out = [];
  for (const state of Object.keys(CHANGE_STATES)) {
    const dir = path.join(base, state);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir).sort()) {
      if (!CR_DIR.test(entry)) continue;
      const full = path.join(dir, entry);
      if (!statSync(full).isDirectory()) continue;
      const cr = readChange(full, state, root);
      if (cr) out.push(cr);
    }
  }
  return out;
}

export function findChange(root, gov, id) {
  const cr = listChanges(root, gov).find((c) => c.id === id);
  if (!cr) throw new AgdError(`Change request ${id} not found under ${gov.changes_dir}/`, { code: "CR_NOT_FOUND" });
  return cr;
}

export function nextChangeId(root, gov) {
  const max = listChanges(root, gov).reduce((m, c) => Math.max(m, Number(c.id?.slice(3)) || 0), 0);
  return `CR-${String(max + 1).padStart(4, "0")}`;
}

const CHANGE_BODY = `
## 1. Request
<!-- What was asked, by whom, and why now. Quote the original request. -->

## 2. Preflight: affected baseline
<!-- Output of the engineering-preflight skill. List every affected ID with its current status. -->
| ID | Kind | Current status | Impact |
|----|------|----------------|--------|

## 3. Conflicts with the accepted baseline
<!-- Business rules, ADRs or contracts this request contradicts. "None" only after checking. -->

## 4. Proposal
<!-- The change to requirements / rules / architecture / contracts. The normative text itself is edited in
     docs/ once the user opens the design window (agd change design <CR>), not here. -->

## 5. Alternatives considered

## 6. Acceptance criteria
<!-- One criterion per line and nothing else in this section: a stable ID, the baseline IDs that govern it and
     one testable statement. Each maps to at least one test in the verification plan. Example:
     - AC-1 [FR-3, BR-2]: A duplicate alert is never escalated.
     Feature and structural change requests need at least one to be approved; "agd plan <CR>" turns them
     into the work order and "agd change close" asks for each one as met or waived. -->

## 7. Verification plan
<!-- Tests, checks and evidence that must exist before the change can be closed. -->

## 8. Implementation notes for ODD
<!-- Scope, files/components, sequencing. Gentle AI executes from here; it does not redefine scope. -->

## 9. Decision
<!-- Filled by the human approver (agd change approve). -->
`;

// ---------------------------------------------------------------------------
// Acceptance criteria: one strictly formatted line each, in the "Acceptance criteria" section of change.md.
// ---------------------------------------------------------------------------

export const CRITERION_FORMAT = "- AC-1 [FR-3, BR-2]: <one testable statement>";
const ACCEPTANCE_HEADING = /^(#{1,6})\s+(?:\d+[.)]\s*)?acceptance criteria\s*$/i;
const ANY_HEADING = /^(#{1,6})\s/;
const CRITERION = /^[-*]\s+(AC-[1-9]\d*)\s+\[([^\]]*)\]\s*:\s+(\S.*)$/;
const GOVERNING_ID = /^(?:FR|BR|NFR|CT|UJ|AD|ADR)-\d+$/;

export const renderCriterion = (n, { ids, text }) => `- AC-${n} [${ids.join(", ")}]: ${text}`;

/** Lines of `text` with HTML comments removed (comments may span lines). */
function withoutComments(text) {
  let open = false;
  return text.split(/\r?\n/).map((line) => {
    let out = "";
    let rest = line;
    while (rest) {
      const at = rest.indexOf(open ? "-->" : "<!--");
      if (at === -1) {
        if (!open) out += rest;
        break;
      }
      if (!open) out += rest.slice(0, at);
      rest = rest.slice(at + (open ? 3 : 4));
      open = !open;
    }
    return out;
  });
}

/** One line of the acceptance section: a criterion, or the reason it is not one. */
function parseCriterion(line, seen) {
  const m = CRITERION.exec(line);
  if (!m) return { problem: `"${line}" is not a criterion; expected ${CRITERION_FORMAT}` };
  const ids = m[2].split(",").map((x) => x.trim()).filter(Boolean);
  const bad = ids.filter((x) => !GOVERNING_ID.test(x));
  if (!ids.length || bad.length) {
    return { problem: `${m[1]} must cite the baseline IDs that govern it${bad.length ? ` ("${bad.join('", "')}" is not an FR/BR/NFR/CT/UJ/AD/ADR ID)` : ""}; expected ${CRITERION_FORMAT}` };
  }
  if (seen.has(m[1])) return { problem: `${m[1]} is defined twice; criterion IDs are unique and stable` };
  return { criterion: { id: m[1], ids, text: m[3] } };
}

/**
 * Acceptance criteria of a change request: `{ criteria: [{ id, ids, text, line }], problems: [] }`.
 * Inside the section every non-blank line outside comments must be a criterion (`CRITERION_FORMAT`); anything
 * else is a problem with its line number, never skipped. The text is kept verbatim.
 */
export function parseAcceptance(text) {
  const criteria = [];
  const problems = [];
  let level = 0; // heading level of the acceptance section while inside it
  withoutComments(String(text ?? "")).forEach((raw, i) => {
    const line = raw.trim();
    const heading = ANY_HEADING.exec(line);
    if (heading && ACCEPTANCE_HEADING.test(line)) level = heading[1].length;
    else if (heading && heading[1].length <= level) level = 0;
    else if (level && line) {
      const { criterion, problem } = parseCriterion(line, new Set(criteria.map((c) => c.id)));
      if (problem) problems.push(`line ${i + 1}: ${problem}`);
      else criteria.push({ ...criterion, line: i + 1 });
    }
  });
  return { criteria, problems };
}

const CRITERION_INPUT = /^(?:[-*]\s+)?(?:(AC-[1-9]\d*)\s+)?(?:\[([^\]]*)\]|([^:\[\]]*))\s*:\s+(\S.*)$/;

/**
 * Criteria given on the command line (`change new --criteria`, repeatable or separated by ";"), as
 * `[{ id, ids, text }]`. Each one is a full criterion line or its short form "FR-3,BR-2: text"; one without
 * an AC number gets the next one. Every result is checked against the documented format.
 */
export function criteriaFromInput(values) {
  const inputs = [values ?? []].flat().filter((v) => typeof v === "string").flatMap((v) => v.split(";")).map((v) => v.trim()).filter(Boolean);
  const out = [];
  const problems = [];
  let last = 0;
  for (const input of inputs) {
    const m = CRITERION_INPUT.exec(input);
    const n = m?.[1] ? Number(m[1].slice(3)) : last + 1;
    const line = m ? `- AC-${n} [${(m[2] ?? m[3]).split(",").map((x) => x.trim()).filter(Boolean).join(", ")}]: ${m[4].trim()}` : input;
    const { criterion, problem } = parseCriterion(line, new Set(out.map((c) => c.id)));
    if (problem) problems.push(m ? problem : `"${input}" is not a criterion; expected "FR-3,BR-2: <one testable statement>" or ${CRITERION_FORMAT}`);
    else out.push(criterion);
    last = Math.max(last, n);
  }
  if (problems.length) {
    throw new AgdError(`--criteria is malformed (CR_ACCEPTANCE_MALFORMED):\n  - ${problems.join("\n  - ")}`, { code: "CR_ACCEPTANCE_MALFORMED" });
  }
  return out;
}

/** Acceptance criteria of a change request as written in its change.md. */
export function changeCriteria(cr) {
  return parseAcceptance(readFileSync(cr.file, "utf8"));
}

/**
 * A feature or structural change request states what "done" means before a human accepts it, and every
 * criterion cites IDs that are valid once the change is accepted (`items`: the index after acceptance).
 */
function requireAcceptance(gov, cr, action, items) {
  if (gov.change_control?.require_acceptance === false) return;
  const where = `${cr.relDir}/change.md`;
  const { criteria, problems } = changeCriteria(cr);
  if (problems.length) {
    throw new AgdError(`Cannot ${action} ${cr.id}: its acceptance criteria are malformed (CR_ACCEPTANCE_MALFORMED) in ${where}:\n  - ${problems.join("\n  - ")}`, { code: "CR_ACCEPTANCE_MALFORMED" });
  }
  if (!criteria.length && cr.meta.type !== "patch") {
    throw new AgdError(
      `Cannot ${action} ${cr.id}: a ${cr.meta.type ?? "feature"} change request needs at least one acceptance criterion (CR_ACCEPTANCE_MISSING). Under "Acceptance criteria" in ${where} add one line per criterion: ${CRITERION_FORMAT}`,
      { code: "CR_ACCEPTANCE_MISSING" },
    );
  }
  const describe = (id) => (items.has(id) ? `is ${items.get(id).status}` : "is not in the baseline");
  const unknown = criteria.flatMap((c) => c.ids.filter((id) => !isActive(items.get(id))).map((id) => `${c.id} cites ${id}, which ${describe(id)}`));
  if (unknown.length) {
    throw new AgdError(
      `Cannot ${action} ${cr.id}: acceptance criteria must cite IDs that are valid once the change is accepted (CR_ACCEPTANCE_UNKNOWN_ID):\n  - ${unknown.join("\n  - ")}`,
      { code: "CR_ACCEPTANCE_UNKNOWN_ID" },
    );
  }
}

/** Questions only the human can answer (front matter "open_questions"); a change request with any is not ready. */
export function openQuestions(meta) {
  return [meta?.open_questions ?? []].flat().filter(Boolean).map(String);
}

const OPEN_QUESTIONS_HINT = "# questions only the human can answer, one per item; approval is refused while any is listed";

function requireNoOpenQuestions(cr, action) {
  const questions = openQuestions(cr.meta);
  if (!questions.length) return;
  throw new AgdError(
    `Cannot ${action} ${cr.id}: it has ${questions.length} open question(s) (CR_OPEN_QUESTIONS):\n  - ${questions.join("\n  - ")}\nAnswer them in the design, then empty "open_questions" in the front matter of ${cr.relDir}/change.md.`,
    { code: "CR_OPEN_QUESTIONS" },
  );
}

export function createChange(root, gov, { title, type = "feature", affects = [], introduces = [], scope = [], acceptance = [], risk = "medium", author = "agent" }) {
  if (!title) throw new AgdError("A change request needs a title");
  if (!CHANGE_TYPES.includes(type)) throw new AgdError(`Unknown change type "${type}" (use ${CHANGE_TYPES.join(", ")})`);
  if (!CHANGE_RISKS.includes(risk)) throw new AgdError(`Unknown risk "${risk}" (use ${CHANGE_RISKS.join(", ")})`);
  const id = nextChangeId(root, gov);
  const baseline = loadBaseline(root);
  const dir = path.join(changesRoot(root, gov), "proposed", `${id}-${slugify(title)}`);
  const createdAt = nowIso();
  ensureDir(path.join(dir, "drafts"));
  const front = renderFrontmatter({
    id,
    title,
    type,
    status: "proposed",
    baseline: baseline.version,
    created: createdAt.slice(0, 10),
    // The time too: agd metrics measures the days waiting for the human from it (created is only a date).
    created_at: createdAt,
    author,
    risk,
    affects,
    introduces,
    scope,
    open_questions: [],
    approved_by: null,
    approved_at: null,
  }).replace(/^open_questions: \[\]$/m, (line) => `${line}  ${OPEN_QUESTIONS_HINT}`);
  const criteria = acceptance.map((c, i) => `${renderCriterion(c.id ? Number(c.id.slice(3)) : i + 1, c)}\n`).join("");
  const body = criteria ? CHANGE_BODY.replace("\n## 7. Verification plan", () => `${criteria}\n## 7. Verification plan`) : CHANGE_BODY;
  writeFileSync(path.join(dir, "change.md"), `${front}\n# ${id}: ${title}\n${body}`);
  writeFileSync(path.join(dir, "drafts", ".gitkeep"), "");
  writeJson(path.join(dir, "drafts.lock.json"), {});
  return readChange(dir, "proposed", root);
}

/** Drafts and the design window are two ways to change the baseline; one change never mixes them. */
function refuseDraftsInWindow(root) {
  const window = designWindow(root);
  if (!window) return;
  throw new AgdError(
    `A design window is open for ${window.cr}: edit docs/ directly inside the window instead of drafting (each edited file is recorded for ${window.cr}). Drafts are only for changes made without a window.`,
    { code: "DESIGN_WINDOW_OPEN_USE_DOCS" },
  );
}

/** Copy a normative file into the CR's drafts/ tree (or start a new one) so it can be edited safely. */
export function draftFile(root, gov, id, target) {
  refuseDraftsInWindow(root);
  const cr = findChange(root, gov, id);
  if (cr.state !== "proposed") throw new AgdError(`${id} is ${cr.state}; drafts can only change while proposed`);
  const rel = toPosix(path.normalize(target)).replace(/^\.\//, "");
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new AgdError(`Draft target must be inside the repository: ${target}`);
  if (!isNormativePath(gov, rel)) {
    throw new AgdError(`${rel} is not a normative path (${gov.normative_paths.join(", ")}). Implementation changes do not need drafts.`);
  }
  const src = path.join(root, rel);
  const dest = path.join(cr.dir, "drafts", rel);
  ensureDir(path.dirname(dest));
  if (!existsSync(dest)) {
    if (existsSync(src)) cpSync(src, dest);
    else writeFileSync(dest, "");
  }
  const lockFile = path.join(cr.dir, "drafts.lock.json");
  const lock = existsSync(lockFile) ? readJsonc(lockFile) : {};
  if (!(rel in lock)) lock[rel] = { base_sha256: existsSync(src) ? fileSha256(src) : null };
  writeJson(lockFile, lock);
  return { cr, target: rel, draft: toPosix(path.relative(root, dest)) };
}

/** Next ADR number across the accepted decisions and every change request's drafts. */
export function nextAdrId(root, gov) {
  const dir = gov.normative.decisions_dir;
  const seen = [];
  const scan = (d) => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d)) {
      const m = /^ADR-(\d{4})/.exec(e);
      if (m) seen.push(Number(m[1]));
    }
  };
  scan(path.join(root, dir));
  for (const cr of listChanges(root, gov)) scan(path.join(cr.dir, "drafts", dir));
  return `ADR-${String(Math.max(0, ...seen) + 1).padStart(4, "0")}`;
}

export function draftAdr(root, gov, id, { title, supersedes = [] }) {
  if (!title) throw new AgdError("An ADR needs a title");
  refuseDraftsInWindow(root);
  const cr = findChange(root, gov, id);
  if (cr.state !== "proposed") throw new AgdError(`${id} is ${cr.state}; drafts can only change while proposed`);
  const adrId = nextAdrId(root, gov);
  const target = `${gov.normative.decisions_dir}/${adrId}-${slugify(title)}.md`;
  const dest = path.join(cr.dir, "drafts", target);
  ensureDir(path.dirname(dest));
  const front = renderFrontmatter({ id: adrId, title, status: "accepted", date: today(), change: id, supersedes, superseded_by: null });
  writeFileSync(
    dest,
    `${front}\n# ${adrId}: ${title}\n\n## Context\n<!-- Forces, constraints and the baseline items (FR/BR/NFR) that make this decision necessary. -->\n\n` +
      `## Options considered\n1. …\n2. …\n\n## Decision\n<!-- What we decided and why, in one paragraph. -->\n\n` +
      `## Consequences\n<!-- Positive, negative, follow-ups, what becomes harder. -->\n\n## Verification\n<!-- How we will know the decision holds (tests, fitness functions, metrics). -->\n` +
      `<!-- Enforcement: add a rule with "adr": "${adrId}" to ${gov.normative.architecture_rules ?? "docs/architecture/rules.json"}; when no import rule can check this decision, ` +
      `add "enforcement: review-only" to the front matter instead. Without either, "agd verify" warns ADR_WITHOUT_RULE. -->\n`,
  );
  const lockFile = path.join(cr.dir, "drafts.lock.json");
  const lock = existsSync(lockFile) ? readJsonc(lockFile) : {};
  lock[target] = { base_sha256: null };
  writeJson(lockFile, lock);
  return { cr, adrId, target, draft: toPosix(path.relative(root, dest)) };
}

/** Globs a change request authorizes for implementation (front matter "scope"). */
export function changeScope(meta) {
  return [meta?.scope ?? []].flat().filter(Boolean).map(String);
}

/** Every change request, patches included, states what it authorizes before a human accepts it. */
function requireScope(gov, cr, action) {
  if (gov.change_control?.require_scope === false || changeScope(cr.meta).length) return;
  throw new AgdError(
    `Cannot ${action} ${cr.id}: a change request must list the paths it authorizes. Add e.g. scope: ["src/billing/**", "tests/billing/**"] to the front matter of ${cr.relDir}/change.md (agd change new --scope sets it).`,
    { code: "CR_SCOPE_MISSING" },
  );
}

function move(cr, root, gov, state, fields) {
  const dest = path.join(changesRoot(root, gov), state, path.basename(cr.dir));
  if (existsSync(dest)) throw new AgdError(`Destination already exists: ${toPosix(path.relative(root, dest))}`);
  const text = setFrontmatterFields(readFileSync(cr.file, "utf8"), fields);
  writeFileSync(cr.file, text);
  mkdirSync(path.dirname(dest), { recursive: true });
  renameRetry(cr.dir, dest);
  return readChange(dest, state, root);
}

/** Rename a directory; on Windows an indexer, antivirus or editor can hold it for a moment, so transient errors are retried briefly. */
function renameRetry(from, to, attempts = 20) {
  for (let attempt = 1; ; attempt++) {
    try {
      return renameSync(from, to);
    } catch (error) {
      if (attempt >= attempts || !["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * attempt);
    }
  }
}

/** Last accepted state of every file an acceptance ever fingerprinted (history folded in order): its hash, or null when the acceptance deleted it. */
function lastAccepted(baseline) {
  const files = {};
  for (const entry of baseline?.history ?? []) Object.assign(files, entry.sha256 ?? {});
  return files;
}

/** Fingerprint of every file in the accepted baseline (history folded in order; deleted files drop out). */
export function acceptedFingerprints(baseline) {
  return Object.fromEntries(Object.entries(lastAccepted(baseline)).filter(([, sha]) => sha));
}

const currentSha = (root, file) => (existsSync(path.join(root, file)) ? fileSha256(path.join(root, file)) : null);

/** Predicate: `file` is exactly as its last acceptance left it (same content, or still deleted). */
function acceptedAs(root) {
  const accepted = lastAccepted(loadBaseline(root));
  return (file) => file in accepted && accepted[file] === currentSha(root, file);
}

/** Every file under the normative paths, as repository-relative paths. */
function normativeFiles(root, gov) {
  const files = new Set();
  for (const glob of gov.normative_paths ?? []) {
    const prefix = literalPrefix(glob);
    const dir = prefix.endsWith("/") || !prefix ? prefix : path.posix.dirname(prefix);
    const base = path.join(root, dir === "." ? "" : dir);
    if (!existsSync(base) || !statSync(base).isDirectory()) continue;
    for (const rel of listFilesRel(base)) files.add(toPosix(path.posix.join(dir === "." ? "" : dir, rel)));
  }
  return [...files].filter((f) => isNormativePath(gov, f) && !/(^|\/)(\.git|node_modules)\//.test(f)).sort();
}

/**
 * The default branch the current branch left, whatever its name (`main` or `master`, the remote copy first),
 * as `{ ref, mergeBase }`. Null on the default branch itself, or without Git.
 */
export function defaultBase(root) {
  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true });
  for (const ref of ["origin/main", "origin/master", "main", "master"]) {
    if (ref.endsWith(branch ?? "\0")) continue;
    const mergeBase = git(root, ["merge-base", ref, "HEAD"], { allowFail: true });
    if (mergeBase) return { ref, mergeBase };
  }
  return null;
}

/**
 * Normative files that differ from the accepted baseline. A file an acceptance already fingerprinted counts
 * only when it differs from that fingerprint, so a later approval on the same branch never takes it again.
 * A file no acceptance fingerprinted (new, or accepted by an older agd) counts when Git reports it changed:
 * uncommitted, or committed on this branch since the default branch. Best effort without Git.
 */
export function changedNormativeFiles(root, gov) {
  const files = new Set();
  const accepted = lastAccepted(loadBaseline(root));
  const asAccepted = acceptedAs(root);
  // Against the accepted fingerprints first: catches edits and deletions even when the baseline is not
  // committed (Git cannot report the deletion of a file it never tracked) or there is no Git at all.
  for (const file of Object.keys(accepted)) if (!asAccepted(file)) files.add(file);
  const prefixes = (gov.normative_paths ?? []).map((g) => literalPrefix(g).replace(/\/$/, "")).filter(Boolean);
  const status = git(root, ["status", "--porcelain", "--untracked-files=all", "--", ...prefixes], { allowFail: true }) ?? "";
  for (const line of status.split("\n").filter(Boolean)) files.add(line.slice(3).split(" -> ").pop());
  const from = defaultBase(root);
  if (from) {
    const diff = git(root, ["diff", "--name-only", from.mergeBase, "HEAD", "--", ...prefixes], { allowFail: true }) ?? "";
    for (const f of diff.split("\n").filter(Boolean)) files.add(f);
  }
  return [...files].filter((f) => isNormativePath(gov, f) && !asAccepted(f)).sort();
}

/** Content fingerprint of each accepted file (null when the change deletes it). */
function hashes(root, files) {
  return Object.fromEntries(files.map((f) => [f, existsSync(path.join(root, f)) ? fileSha256(path.join(root, f)) : null]));
}

const sorted = (xs) => [...xs].sort();

/** Architecture rules as they are on disk, or as the overlay (drafts) would leave them. */
function rulesDocument(root, gov, overlay) {
  const rel = gov.normative?.architecture_rules;
  const file = rel ? (overlay?.get(rel) ?? path.join(root, rel)) : null;
  return file && existsSync(file) ? parseJsonc(readFileSync(file, "utf8"), rel) : { rules: [] };
}

/**
 * Rule registry (`rules` in baseline.json) after accepting `files`, and its delta. The registry moves only
 * when the rules file is one of the accepted files. Seeding mirrors the ID registry: a baseline that was
 * never accepted starts empty; an accepted one without a registry (older agd) takes the current rules as
 * accepted when this change does not touch them, and otherwise cannot tell what changed (`unknown`).
 */
function rulesLedger(root, gov, baseline, files, overlay) {
  const rel = gov.normative?.architecture_rules;
  const none = { added: [], removed: [], changed: [], except_added: [] };
  if (!rel) return { registry: baseline.rules, delta: none, unknown: false };
  const touched = files.includes(rel);
  if (!touched && baseline.rules) return { registry: baseline.rules, delta: none, unknown: false };
  const current = ruleRegistry(rulesDocument(root, gov, overlay));
  if (!touched) return { registry: current, delta: none, unknown: false };
  const unknown = !baseline.rules && baseline.status === "accepted";
  return { registry: current, delta: unknown ? none : diffRules(baseline.rules ?? {}, current), unknown };
}

/** What a human must look at before accepting: weakened or rewritten design, never routine additions. */
function attentionItems(ids, rules) {
  const out = ids.rewritten.map((id) => `${id}: the body of an accepted item was rewritten`);
  // For bullet-style items the title is the whole statement, so a new title is a new meaning.
  for (const c of ids.changed.filter((x) => x.title)) out.push(`${c.id}: title changed "${c.title[0]}" -> "${c.title[1]}"`);
  for (const id of rules.removed) out.push(`${id}: architecture rule removed`);
  for (const id of rules.changed) out.push(`${id}: architecture rule changed`);
  for (const e of rules.except_added) out.push(`${e.rule}: except added for ${e.pattern} (the rule no longer applies there)`);
  if (rules.unknown) out.push(`${rules.file}: changed, and this baseline has no rule registry yet (older agd), so the previous rules are unknown; review the whole file`);
  return out;
}

/** Deterministic, human-readable digest of an acceptance (same input, same text). */
export function renderDigest(d) {
  const row = (label, values) => `  ${label}: ${values.length ? values.join(", ") : "none"}`;
  const lines = [`Digest of ${d.cr} (${d.type}): baseline v${d.baseline.from}${d.baseline.changed ? ` -> v${d.baseline.to}` : " (unchanged)"}`, `IDs`];
  lines.push(row("added", d.ids.added));
  lines.push(row("changed", d.ids.changed.map((c) => `${c.id} (${[c.title && `title "${c.title[0]}" -> "${c.title[1]}"`, c.status && `status ${c.status[0]} -> ${c.status[1]}`].filter(Boolean).join("; ")})`)));
  lines.push(row("rewritten", d.ids.rewritten));
  lines.push(`Architecture rules${d.rules.file ? ` (${d.rules.file})` : ""}`);
  lines.push(row("rules added", d.rules.added), row("rules removed", d.rules.removed), row("rules changed", d.rules.changed));
  lines.push(row("except added", d.rules.except_added.map((e) => `${e.rule} ${e.pattern}`)));
  lines.push(`Normative files accepted (${d.files.length})`, ...(d.files.length ? d.files.map((f) => `  ~ ${f}`) : ["  none"]));
  if (d.outside?.length) lines.push(`Edited outside the agent (${d.outside.length}): accepted, but not recorded by the guard; check they belong to ${d.cr}`, ...d.outside.map((f) => `  ? ${f}`));
  if (d.stamp || d.review) lines.push("Review");
  if (d.review) lines.push(`  review: ${reviewSummary(d.review)}`);
  if (d.stamp) lines.push(`  stamp: a review of exactly these files carries the line "${REVIEW_STAMP_LABEL}: ${d.stamp}"`);
  if (d.attention.length) lines.push(`Attention (${d.attention.length}): review these; accepting them needs --ack on approve/promote`, ...d.attention.map((a) => `  ! ${a}`));
  return lines.join("\n");
}

/**
 * Diff the docs index against the ID registry (`ids` in baseline.json) for the acceptance of `cr`, enforce
 * the integrity rules of an approval, and return the plan of that acceptance: the next registries (`ids`,
 * `rules`), the `ids`/`rules` fields of the new history entry, the digest, and `empty` when nothing
 * normative changes. Pure: reads only (drafts are read through `overlay`). Throws when the approval is not sound.
 *
 * Seeding: a baseline that was never accepted has an empty registry, so its first acceptance defines every
 * ID. An accepted baseline without `ids` (written by an older agd) is seeded lazily at its next acceptance:
 * the pre-approval state is only known for the files this CR did not change, so IDs found there are known
 * to pre-exist (they still count for ID_REUSED). Only the IDs the CR lists in `introduces` are attributed to
 * it; every other ID is registered with `cr: null` (defined before the registry existed), and the
 * removed/changed checks start with the next acceptance. The history entry is marked `seeded: true`.
 * Body hashes are seeded the same way: a registered ID without `body_sha256` gets one now, the rewrite
 * check starts with the next acceptance, and the history entry is marked `hashes_seeded: true`.
 * A body is compared, and its hash moves, only for items in the files this acceptance takes: an edit in
 * any other file is not being accepted, so it neither blocks this change request nor becomes the reference.
 */
function ledgerFor(root, gov, baseline, cr, files, version, overlay) {
  const current = new Map([...buildIndex(root, gov, { overlay }).items.values()].map((i) => [i.id, i]));
  const hash = new Map([...current.values()].map((i) => [i.id, bodyHash(i)]));
  const introduces = [cr.meta.introduces ?? []].flat();
  const affects = new Set([cr.meta.affects ?? []].flat());
  const seeded = !baseline.ids && baseline.status === "accepted";
  const changedFiles = new Set(files);
  const registry = seeded
    ? Object.fromEntries([...current.values()].filter((i) => !changedFiles.has(i.file)).map((i) => [i.id, { title: i.title, status: i.status, cr: null, version: baseline.version, body_sha256: hash.get(i.id) }]))
    : (baseline.ids ?? {});
  const known = Object.keys(registry).filter((id) => current.has(id));

  const added = seeded ? introduces.filter((id) => current.has(id) && !registry[id]) : [...current.keys()].filter((id) => !registry[id]);
  const removed = seeded ? [] : Object.keys(registry).filter((id) => !current.has(id));
  const changed = known.filter((id) => current.get(id).title !== registry[id].title || current.get(id).status !== registry[id].status);
  const accepting = (id) => changedFiles.has(current.get(id).file);
  const rewritten = known.filter((id) => accepting(id) && registry[id].body_sha256 && registry[id].body_sha256 !== hash.get(id));
  const hashesSeeded = !seeded && known.some((id) => !registry[id].body_sha256);
  const rules = rulesLedger(root, gov, baseline, files, overlay);

  const empty = !files.length && !added.length && !changed.length && !removed.length && !rewritten.length;
  const problems = [];
  // A patch may authorize code that makes the implementation match the accepted baseline: no design change.
  if (empty && cr.meta.type !== "patch") {
    problems.push(["CR_EMPTY", `${cr.id} changes no baseline file and no ID; a ${cr.meta.type ?? "feature"} change request must carry a design change (a defect fix that changes no design is --type patch)`]);
  }
  for (const id of introduces.filter((x) => !current.has(x))) problems.push(["INTRODUCED_MISSING", `${id} is listed in "introduces" but is not defined in the baseline`]);
  for (const id of introduces.filter((x) => registry[x])) {
    problems.push(["ID_REUSED", `${id} is listed in "introduces" but was already defined${registry[id].cr ? ` by ${registry[id].cr}` : ""} (v${registry[id].version}); use a new ID`]);
  }
  for (const id of removed) problems.push(["ID_REMOVED", `${id} was removed from the baseline; mark it superseded or deprecated instead of deleting it`]);
  for (const id of changed.filter((x) => current.get(x).title !== registry[x].title && !affects.has(x))) {
    problems.push(["ID_CHANGED_WITHOUT_AFFECTS", `${id} changed title ("${registry[id].title}" -> "${current.get(id).title}") but ${cr.id} does not list it in "affects"`]);
  }
  for (const id of rewritten.filter((x) => !affects.has(x))) {
    problems.push(["ID_REWRITTEN_WITHOUT_AFFECTS", `the body of ${id} (${current.get(id).file}) changed but ${cr.id} does not list it in "affects"; list it, or restore the accepted text and supersede the item with a new ID`]);
  }
  if (problems.length) {
    throw new AgdError(`Cannot accept ${cr.id}:\n  - ${problems.map(([code, msg]) => `${code}: ${msg}`).join("\n  - ")}`, { code: problems[0][0] });
  }
  const warnings = added.filter((id) => !introduces.includes(id)).map((id) => ({ code: "ID_NOT_INTRODUCED", message: `${id} is new but ${cr.id} does not list it in "introduces"` }));

  const ids = {};
  for (const id of sorted(current.keys())) {
    const prev = registry[id] ?? (seeded && !added.includes(id) ? { cr: null, version: baseline.version } : { cr: cr.id, version });
    const body = accepting(id) || !prev.body_sha256 ? hash.get(id) : prev.body_sha256;
    ids[id] = { title: current.get(id).title, status: current.get(id).status, cr: prev.cr, version: prev.version, body_sha256: body };
  }
  const entry = { added: sorted(added), changed: sorted(changed), removed: sorted(removed), rewritten: sorted(rewritten), ...(seeded ? { seeded: true } : {}), ...(hashesSeeded ? { hashes_seeded: true } : {}) };
  const pair = (from, to) => (from === to ? null : [from, to]);
  const digestIds = {
    added: entry.added,
    changed: entry.changed.map((id) => ({ id, title: pair(registry[id].title, current.get(id).title), status: pair(registry[id].status, current.get(id).status) })),
    rewritten: entry.rewritten,
  };
  const digestRules = { file: gov.normative?.architecture_rules ?? null, ...rules.delta, unknown: rules.unknown };
  const digest = {
    cr: cr.id,
    type: cr.meta.type ?? "feature",
    baseline: { from: baseline.version, to: empty ? baseline.version : version, changed: !empty },
    ids: digestIds,
    rules: digestRules,
    files: sorted(files),
    attention: attentionItems(digestIds, digestRules),
  };
  const rulesTouched = rules.unknown || Object.values(rules.delta).some((v) => v.length);
  return { ids, rules: rules.registry, entry, rulesEntry: rulesTouched ? { ...rules.delta, ...(rules.unknown ? { seeded: true } : {}) } : null, warnings, digest, empty };
}

// ---------------------------------------------------------------------------
// Independent review (agd-reviewer): a review.md (or reviews/*.md) in the change request folder. Its last
// "Verdict:" line is machine-readable; "Reviewed: <stamp>" ties it to the content that was reviewed.
// ---------------------------------------------------------------------------

export const REVIEW_VERDICTS = { ready: "ready for human approval", changes_required: "changes required" };
export const REVIEW_STAMP_LABEL = "Reviewed";
const VERDICT_LINE = /^\s*Verdict:\s*(ready for human approval|changes required)\s*\.?\s*$/gim;
const STAMP_LINE = new RegExp(`^\\s*${REVIEW_STAMP_LABEL}:\\s*([0-9a-f]{12})\\s*$`, "im");

/** Short fingerprint of the content an acceptance takes: it changes whenever one of `files` changes. */
function reviewStamp(root, files, overlay) {
  if (!files.length) return null;
  const at = (f) => overlay?.get(f) ?? path.join(root, f);
  return sha256(sorted(files).map((f) => `${f}:${existsSync(at(f)) ? fileSha256(at(f)) : "deleted"}`).join("\n")).slice(0, 12);
}

/** The newest review file of a change request, or null. */
function reviewFile(cr) {
  const candidates = [path.join(cr.dir, "review.md"), ...listFilesRel(path.join(cr.dir, "reviews")).filter((f) => f.endsWith(".md")).map((f) => path.join(cr.dir, "reviews", f))];
  return candidates.filter((f) => existsSync(f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? null;
}

/**
 * What the review of a change request says about the acceptance of `files`: `{ file, verdict, stale }` or null
 * without a review file. `verdict` is a key of REVIEW_VERDICTS, or null when no verdict line can be read.
 * Stale: the review's stamp is not the current one; without a stamp, an accepted file is newer than the review.
 */
function changeReview(root, cr, files, overlay, stamp) {
  const file = reviewFile(cr);
  if (!file) return null;
  const text = readFileSync(file, "utf8");
  const said = [...text.matchAll(VERDICT_LINE)].at(-1)?.[1].toLowerCase();
  const verdict = Object.keys(REVIEW_VERDICTS).find((k) => REVIEW_VERDICTS[k] === said) ?? null;
  const reviewed = STAMP_LINE.exec(text)?.[1] ?? null;
  const at = (f) => overlay?.get(f) ?? path.join(root, f);
  const newer = () => files.some((f) => existsSync(at(f)) && statSync(at(f)).mtimeMs > statSync(file).mtimeMs);
  const stale = files.length > 0 && (reviewed ? reviewed !== stamp : newer());
  return { file: toPosix(path.relative(root, file)), verdict, stale };
}

function reviewSummary(review) {
  if (!review.verdict) return `unreadable verdict (${review.file} has no "Verdict: ${REVIEW_VERDICTS.ready}" or "Verdict: ${REVIEW_VERDICTS.changes_required}" line)`;
  return `${REVIEW_VERDICTS[review.verdict]}${review.stale ? ", stale" : ""} (${review.file}${review.stale ? "; accepted files changed after the review" : ""})`;
}

/**
 * Plan the acceptance of `files` for a change request without writing anything: the next version, the
 * registries and the digest. `overlay` maps normative paths to the drafts that would replace them;
 * `outside` lists the files taken from a design window that the guard did not record.
 */
function planAcceptance(root, gov, cr, files, overlay, outside = []) {
  const baseline = loadBaseline(root);
  const level = BUMP_BY_TYPE[cr.meta.type] ?? "minor";
  const first = baseline.status !== "accepted";
  const version = first && baseline.version === "0.0.0" ? "1.0.0" : first ? baseline.version : bumpSemver(baseline.version, level);
  const ledger = ledgerFor(root, gov, baseline, cr, files, version, overlay);
  const stamp = reviewStamp(root, files, overlay);
  const review = changeReview(root, cr, files, overlay, stamp);
  const attention = review?.verdict === "changes_required" ? [...ledger.digest.attention, `${review.file}: the review verdict is "${REVIEW_VERDICTS.changes_required}"`] : ledger.digest.attention;
  const digest = { ...ledger.digest, outside: sorted(outside), stamp, review, attention };
  return { ...ledger, digest, baseline, version: ledger.empty ? baseline.version : version };
}

/** Attention items block the acceptance until the human repeats the command with --ack (approve cannot prompt). */
function requireAck(cr, digest, ack, action) {
  if (ack || !digest.attention.length) return;
  throw new AgdError(
    `${cr.id} needs an explicit acknowledgement before "agd change ${action}" accepts it (APPROVAL_NEEDS_ACK).\n${renderDigest(digest)}\nNothing was written. If this is what you intend to accept, run: agd change ${action} ${cr.id} --ack`,
    { code: "APPROVAL_NEEDS_ACK" },
  );
}

/** Record a planned acceptance as a new baseline version. Returns { version, previous, warnings } for rollback. */
function acceptBaseline(root, cr, by, files, plan) {
  const baselineFile = path.join(root, PATHS.baseline);
  const previous = existsSync(baselineFile) ? readFileSync(baselineFile) : null;
  const { baseline, version } = plan;
  const at = nowIso();
  let documentationLevel = baseline.documentation_level ?? null;
  try {
    documentationLevel = assessDocumentation(root, loadGovernance(root)).level;
  } catch {
    // keep the previous value
  }
  // Attention items reach this point only when the human passed --ack: recorded so "agd garden" can count them.
  const acknowledged = plan.digest?.attention ?? [];
  const entry = {
    version,
    change: cr.id,
    title: cr.meta.title,
    at,
    by,
    files,
    sha256: hashes(root, files),
    ids: plan.entry,
    ...(plan.rulesEntry ? { rules: plan.rulesEntry } : {}),
    ...(acknowledged.length ? { acknowledged } : {}),
  };
  writeJson(baselineFile, {
    ...baseline,
    schema_version: 1,
    version,
    status: "accepted",
    accepted_at: at,
    documentation_level: documentationLevel,
    ids: plan.ids,
    ...(plan.rules ? { rules: plan.rules } : {}),
    history: [...(baseline.history ?? []), entry],
  });
  return { version, previous, baselineFile, warnings: plan.warnings };
}

const draftTargets = (cr) => cr.drafts.filter((d) => d !== ".gitkeep");
/** Normative path -> draft file, to index the baseline as the drafts would leave it. */
const draftOverlay = (cr) => new Map(draftTargets(cr).map((target) => [target, path.join(cr.dir, "drafts", target)]));

/**
 * Digest of what accepting a change request would do, without accepting it (read-only; agents may run it).
 * Proposed without drafts: the files `approve` would accept. With drafts: what `promote` would apply.
 */
export function changeDigest(root, gov, id) {
  const cr = findChange(root, gov, id);
  const targets = draftTargets(cr);
  const pending = cr.state === "proposed" || (cr.state === "approved" && targets.length && !cr.meta.promoted_at);
  if (!pending) throw new AgdError(`${id} is ${cr.meta.status ?? cr.state} and has nothing left to accept; its accepted digest is in the history of ${PATHS.baseline}`);
  if (targets.length) return planAcceptance(root, gov, cr, targets, draftOverlay(cr)).digest;
  const { files, outside } = directFiles(root, gov, id, designWindow(root));
  return planAcceptance(root, gov, cr, files, undefined, outside).digest;
}

/** `git diff` output; a diff that finds differences exits 1, which is not a failure here. */
const gitDiff = (root, args) => spawnSync("git", ["diff", ...args], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout ?? "";

/**
 * The text of what accepting a change request would accept (read-only; agents may run it): a diff of the
 * files its digest lists. Direct edits are compared with the point where this branch left the default
 * branch (see `defaultBase`), or with HEAD on the default branch itself; files Git does not track yet are
 * shown whole. Drafts are compared with the baseline files they would replace.
 * Returns `{ cr, files, base, text }`; `base` is null when there is no commit to compare with.
 */
export function changeDiff(root, gov, id) {
  const { files } = changeDigest(root, gov, id);
  const cr = findChange(root, gov, id);
  if (draftTargets(cr).length) {
    const overlay = draftOverlay(cr);
    const text = files.map((f) => gitDiff(root, ["--no-index", "--", existsSync(path.join(root, f)) ? f : "/dev/null", toPosix(path.relative(root, overlay.get(f)))])).join("");
    return { cr: cr.id, files, base: "the baseline files its drafts replace", text };
  }
  if (!git(root, ["rev-parse", "--verify", "-q", "HEAD"], { allowFail: true })) return { cr: cr.id, files, base: null, text: "" };
  const from = defaultBase(root);
  const base = from ? `${from.ref} (merge base ${from.mergeBase.slice(0, 12)})` : "HEAD (this is the default branch: uncommitted changes only)";
  const untracked = files.length ? (git(root, ["ls-files", "--others", "--exclude-standard", "--", ...files], { allowFail: true }) ?? "").split("\n").filter(Boolean) : [];
  const tracked = files.filter((f) => !untracked.includes(f));
  let text = tracked.length ? gitDiff(root, [from?.mergeBase ?? "HEAD", "--", ...tracked]) : "";
  for (const f of untracked) text += gitDiff(root, ["--no-index", "--", "/dev/null", f]);
  return { cr: cr.id, files, base, text };
}

/** Normative files whose content differs from the snapshot taken when the window opened (edited, created or deleted since). */
function changedSinceOpened(root, gov, window) {
  const now = new Set([...normativeFiles(root, gov), ...Object.keys(window.snapshot)]);
  return [...now].filter((f) => (window.snapshot[f] ?? null) !== currentSha(root, f)).sort();
}

/**
 * Changed normative files a direct approval of `id` accepts, as `{ files, outside }`.
 * The window's CR takes every normative file that changed since its window opened, whoever edited it;
 * `outside` are the ones the guard did not record (a human in an editor, a shell command). A window written
 * by an older agd has no snapshot: it takes its recorded files, and refuses to accept nothing while other
 * normative files changed. Any other CR never takes the files recorded in the window.
 */
function directFiles(root, gov, id, window) {
  const changed = changedNormativeFiles(root, gov);
  const recorded = new Set(window?.files ?? []);
  if (window?.cr !== id) return { files: changed.filter((f) => !recorded.has(f)), outside: [] };
  if (window.snapshot) {
    const asAccepted = acceptedAs(root);
    const files = changedSinceOpened(root, gov, window).filter((f) => !asAccepted(f));
    return { files, outside: files.filter((f) => !recorded.has(f)) };
  }
  const files = changed.filter((f) => recorded.has(f));
  const unrecorded = changed.filter((f) => !recorded.has(f));
  if (!files.length && unrecorded.length) {
    throw new AgdError(
      `${id} would accept no file (DESIGN_WINDOW_NO_SNAPSHOT): its design window was opened by an older agd, recorded no edited file, and these normative files changed: ${unrecorded.join(", ")}. ` +
        `If they belong to ${id}, close the window ("agd change design --close") and approve again: without a window the approval accepts every changed normative file. Otherwise revert them first.`,
      { code: "DESIGN_WINDOW_NO_SNAPSHOT" },
    );
  }
  return { files, outside: [] };
}

/**
 * Approve a change request (human-only). If the baseline was edited directly in docs/ (design window, no
 * drafts), approval also accepts those edits into the baseline: version bump + history. With drafts,
 * `promote` does that. A patch that changes nothing normative is approved without touching baseline.json:
 * the change request records `baseline_after` (the unchanged version) and an empty `accepted_files`.
 * Attention items in the digest (rewritten items, removed or changed rules, added exceptions) need `ack`.
 */
export function approveChange(root, gov, id, { by, note, validate, ack = false }) {
  if (!by) throw new AgdError("Approval requires --by <name> (a human approver)");
  const cr = findChange(root, gov, id);
  if (cr.state !== "proposed") throw new AgdError(`${id} is ${cr.state}, only proposed changes can be approved`);
  requireScope(gov, cr, "approve");
  requireNoOpenQuestions(cr, "approve");
  const baseline = loadBaseline(root);
  const window = designWindow(root);
  const direct = draftTargets(cr).length === 0;
  if (!direct && window?.cr === id && window.files.length) {
    throw new AgdError(
      `${id} has both drafts (${draftTargets(cr).join(", ")}) and files edited in its design window (${window.files.join(", ")}); approving would accept one and lose the other. ` +
        `Either remove the drafts (delete them from ${cr.relDir}/drafts/ and their entries in drafts.lock.json) and approve the window edits, or close the window ("agd change design --close"), revert its edits and promote the drafts.`,
      { code: "CR_MIXED_DRAFTS_AND_WINDOW" },
    );
  }
  const stale = [];
  for (const [target, entry] of Object.entries(cr.lock)) {
    const current = existsSync(path.join(root, target)) ? fileSha256(path.join(root, target)) : null;
    if (current !== entry.base_sha256) stale.push(target);
  }
  if (stale.length) {
    throw new AgdError(`${id} was drafted against an older version of: ${stale.join(", ")}. Re-draft (agd change rebase ${id}) and re-review before approving.`, { code: "STALE_DRAFTS" });
  }
  if (direct && validate) {
    const problems = validate();
    if (problems.length) throw new AgdError(`Cannot approve ${id}: the baseline in docs/ is inconsistent:\n  - ${problems.join("\n  - ")}`, { code: "BASELINE_INVALID" });
  }
  requireAcceptance(gov, cr, "approve", buildIndex(root, gov, { overlay: direct ? undefined : draftOverlay(cr) }).items);
  const fields = { status: "approved", approved_by: by, approved_at: nowIso() };
  // When the design started: kept for the change request's metrics (the window file is local and removed below).
  if (window?.cr === id && window.opened_at) fields.design_opened_at = window.opened_at;
  if (note) fields.approval_note = note;
  if (cr.meta.baseline && cr.meta.baseline !== baseline.version) fields.approved_against_baseline = baseline.version;
  let warnings = [];
  let digest = null;
  if (direct) {
    const { files, outside } = directFiles(root, gov, id, window);
    const plan = planAcceptance(root, gov, cr, files, undefined, outside);
    digest = plan.digest;
    requireAck(cr, digest, ack, "approve");
    if (!plan.empty) warnings = acceptBaseline(root, cr, by, files, plan).warnings;
    Object.assign(fields, { baseline_after: plan.version, accepted_files: files });
  } else {
    // Drafts are accepted (and checked, and acknowledged) by `promote`; here the digest only informs.
    try {
      digest = planAcceptance(root, gov, cr, draftTargets(cr), draftOverlay(cr)).digest;
    } catch {
      digest = null;
    }
  }
  const approved = move(cr, root, gov, "approved", fields);
  if (window?.cr === id) closeDesignWindow(root);
  return Object.assign(approved, { warnings, digest });
}

export function rejectChange(root, gov, id, { by, reason }) {
  if (!by) throw new AgdError("Rejection requires --by <name>");
  const cr = findChange(root, gov, id);
  if (cr.state !== "proposed") {
    const undo =
      cr.state === "approved"
        ? `An approval is undone in Git: revert the approval commit before it is merged, or supersede ${id} with a new change request that restores the previous design (or close it with "agd change close ${id} --status withdrawn" when nothing was implemented).`
        : `It is already closed as ${cr.meta.status ?? "archived"}.`;
    throw new AgdError(`${id} is ${cr.state}; only a proposed change request can be rejected (CR_NOT_PROPOSED). ${undo}`, { code: "CR_NOT_PROPOSED" });
  }
  const rejected = move(cr, root, gov, "archived", { status: "rejected", closed_by: by, closed_at: nowIso(), reason: reason ?? null });
  if (designWindow(root)?.cr === id) closeDesignWindow(root);
  return rejected;
}

// ---------------------------------------------------------------------------
// Design window: a human (`agd change design <CR>`) lets any agent edit the baseline for one proposed CR.
// The state lives under .engineering/ (human-only for agents): a snapshot of the normative files when the
// window opened and the files the guard plugin saw an agent edit. Approval accepts every normative file
// that changed since the snapshot and names the ones the guard did not record.
// ---------------------------------------------------------------------------

export function designWindow(root) {
  const file = path.join(root, PATHS.designWindow);
  if (!existsSync(file)) return null;
  try {
    const w = readJsonc(file);
    if (!w?.cr) return null;
    // `snapshot` is absent in windows written by older versions: approval then falls back to `files`.
    const snapshot = w.snapshot && typeof w.snapshot === "object" ? w.snapshot : null;
    return { ...w, files: [w.files ?? []].flat(), snapshot };
  } catch {
    return null;
  }
}

export function openDesignWindow(root, gov, id, { by }) {
  const cr = findChange(root, gov, id);
  if (cr.state !== "proposed") throw new AgdError(`${id} is ${cr.state}; a design window opens only for proposed changes`);
  const current = designWindow(root);
  if (current?.cr === id) return current;
  if (current) {
    throw new AgdError(`A design window is already open for ${current.cr}. Approve, reject or close it first (agd change design --close).`, { code: "DESIGN_WINDOW_OPEN" });
  }
  // A window closed with "design --close" is suspended, not discarded: reopening it for the same change request
  // continues from its first snapshot, so edits made before it was closed are still accepted.
  const suspended = readSuspended(root)[id];
  const snapshot = suspended?.snapshot ?? Object.fromEntries(normativeFiles(root, gov).map((f) => [f, currentSha(root, f)]));
  // A reopened window keeps the time it first opened: design time is measured from there (metrics.json).
  const value = { cr: id, title: cr.meta.title ?? null, opened_at: suspended?.opened_at ?? nowIso(), opened_by: by ?? null, files: suspended?.files ?? [], snapshot };
  dropSuspended(root, id);
  writeJson(path.join(root, PATHS.designWindow), value);
  return value;
}

const suspendedFile = (root) => path.join(root, PATHS.designWindow.replace(/\.json$/, ".suspended.json"));

function readSuspended(root) {
  try {
    return JSON.parse(readFileSync(suspendedFile(root), "utf8")) ?? {};
  } catch {
    return {};
  }
}

function dropSuspended(root, id) {
  const all = readSuspended(root);
  if (!(id in all)) return;
  delete all[id];
  if (Object.keys(all).length) writeJson(suspendedFile(root), all);
  else rmSync(suspendedFile(root), { force: true });
}

/**
 * Close the open design window. With `suspend` (the human's "design --close") its snapshot and recorded files are kept
 * for the same change request; without it (approval, rejection) the window is discarded.
 */
export function closeDesignWindow(root, { suspend = false } = {}) {
  const window = designWindow(root);
  if (window?.cr) {
    if (suspend && window.snapshot) {
      const kept = { files: window.files ?? [], snapshot: window.snapshot, ...(window.opened_at ? { opened_at: window.opened_at } : {}) };
      writeJson(suspendedFile(root), { ...readSuspended(root), [window.cr]: kept });
    } else dropSuspended(root, window.cr);
  }
  rmSync(path.join(root, PATHS.designWindow), { force: true });
}

/** Record a normative file edited inside the open window (deduplicated). Returns the window, or null when none is open. */
export function recordDesignEdit(root, rel) {
  const window = designWindow(root);
  if (!window) return null;
  const file = toPosix(rel).replace(/^\.\//, "");
  if (!window.files.includes(file)) {
    window.files = [...window.files, file].sort();
    writeJson(path.join(root, PATHS.designWindow), window);
  }
  return window;
}

/** Re-base proposed drafts whose target changed since drafting: refresh the lock (content must be re-reviewed). */
export function rebaseChange(root, gov, id) {
  const cr = findChange(root, gov, id);
  if (cr.state !== "proposed") throw new AgdError(`${id} is ${cr.state}; only proposed changes can be rebased`);
  const lock = {};
  const changed = [];
  for (const [target, entry] of Object.entries(cr.lock)) {
    const file = path.join(root, target);
    const current = existsSync(file) ? fileSha256(file) : null;
    if (current !== entry.base_sha256) changed.push(target);
    lock[target] = { base_sha256: current };
  }
  writeJson(path.join(cr.dir, "drafts.lock.json"), lock);
  return { cr, changed };
}

const BUMP_BY_TYPE = { structural: "major", feature: "minor", patch: "patch" };

/**
 * Apply the approved drafts to the normative baseline (human-only).
 * Fails without touching anything when a target changed after the draft was made.
 */
export function promoteChange(root, gov, id, { by, validate, ack = false }) {
  if (!by) throw new AgdError("Promotion requires --by <name>");
  const cr = findChange(root, gov, id);
  if (cr.state !== "approved") throw new AgdError(`${id} is ${cr.state}; only approved changes can be promoted`);
  if (cr.meta.promoted_at) throw new AgdError(`${id} was already promoted at ${cr.meta.promoted_at}`);
  requireScope(gov, cr, "promote");
  requireNoOpenQuestions(cr, "promote");
  const targets = draftTargets(cr);
  const conflicts = [];
  for (const target of targets) {
    if (!isNormativePath(gov, target)) conflicts.push(`${target} (not a normative path)`);
    const file = path.join(root, target);
    const current = existsSync(file) ? fileSha256(file) : null;
    const base = cr.lock[target]?.base_sha256 ?? null;
    if (!(target in cr.lock)) conflicts.push(`${target} (missing from drafts.lock.json)`);
    else if (current !== base) conflicts.push(`${target} (changed since it was drafted)`);
  }
  if (conflicts.length) throw new AgdError(`Cannot promote ${id}:\n  - ${conflicts.join("\n  - ")}`, { code: "PROMOTE_CONFLICT" });

  requireAcceptance(gov, cr, "promote", buildIndex(root, gov, { overlay: draftOverlay(cr) }).items);
  // Planned from the drafts before any file is touched: integrity errors and the acknowledgement come first.
  const plan = planAcceptance(root, gov, cr, targets, draftOverlay(cr));
  if (plan.empty) throw new AgdError(`${id} carries no drafts and changes no ID; there is nothing to promote`, { code: "CR_EMPTY" });
  requireAck(cr, plan.digest, ack, "promote");

  const backups = new Map();
  for (const target of targets) {
    const file = path.join(root, target);
    backups.set(file, existsSync(file) ? readFileSync(file) : null);
    ensureDir(path.dirname(file));
    cpSync(path.join(cr.dir, "drafts", target), file);
  }
  const restoreDocs = () => {
    for (const [file, content] of backups) {
      if (content === null) rmSync(file, { force: true });
      else writeFileSync(file, content);
    }
  };
  let accepted;
  try {
    accepted = acceptBaseline(root, cr, by, targets, plan);
  } catch (error) {
    restoreDocs();
    throw error;
  }
  const { version, previous: baselineBefore, baselineFile, warnings } = accepted;
  const at = nowIso();
  const restore = () => {
    restoreDocs();
    if (baselineBefore === null) rmSync(baselineFile, { force: true });
    else writeFileSync(baselineFile, baselineBefore);
  };
  if (validate) {
    const problems = validate();
    if (problems.length) {
      restore();
      throw new AgdError(`Promotion of ${id} rolled back; the resulting baseline is invalid:\n  - ${problems.join("\n  - ")}`, { code: "PROMOTE_INVALID" });
    }
  }
  writeFileSync(cr.file, setFrontmatterFields(readFileSync(cr.file, "utf8"), { promoted_at: at, promoted_by: by, baseline_after: version }));
  return { cr: readChange(cr.dir, cr.state, root), version, files: targets, warnings, digest: plan.digest };
}

const criterionId = (x) => String(x).trim().toUpperCase().replace(/^CR-\d+\//, "");

/**
 * The human states every criterion of an implemented change request as met or waived, exactly once.
 * `met` may be ["all"]: every criterion that is not waived. Returns the front-matter fields to record.
 */
function statedCriteria(cr, criteria, met, waived) {
  const known = criteria.map((c) => c.id);
  const waivedIds = waived.map(criterionId);
  const all = met.some((x) => criterionId(x) === "ALL");
  const metIds = all ? known.filter((x) => !waivedIds.includes(x)) : met.map(criterionId);
  const stated = [...metIds, ...waivedIds];
  const invalid = [
    ...stated.filter((x) => !known.includes(x)).map((x) => `${x} is not a criterion of ${cr.id}`),
    ...known.filter((x) => stated.filter((y) => y === x).length > 1).map((x) => `${x} is stated more than once`),
  ];
  if (invalid.length) {
    throw new AgdError(`Cannot close ${cr.id} (CR_CRITERIA_INVALID): ${[...new Set(invalid)].join("; ")}. Its criteria are ${known.join(", ")}; state each one once with --met or --waived.`, { code: "CR_CRITERIA_INVALID" });
  }
  const missing = known.filter((x) => !stated.includes(x));
  if (missing.length) {
    throw new AgdError(
      `Cannot close ${cr.id} as implemented (CR_CRITERIA_UNSTATED): state every acceptance criterion as met or waived. Not stated: ${missing.join(", ")}. ` +
        `Run: agd change close ${cr.id} --met <ids> (or --met all), with --waived <ids> for the ones knowingly not delivered.`,
      { code: "CR_CRITERIA_UNSTATED" },
    );
  }
  return { criteria_met: known.filter((x) => metIds.includes(x)), criteria_waived: known.filter((x) => waivedIds.includes(x)) };
}

const EVIDENCE = /^\s*(?:CR-\d+\/)?(AC-\d+)\s*=\s*(\S[\s\S]*)$/i;

/** One front-matter line per item: no line breaks, no double quotes, no " #" (the parser reads it as a comment). */
const frontmatterSafe = (text) => String(text).replace(/\s+/g, " ").replace(/"/g, "'").replace(/\s+(?=#)/g, "").trim();

/** "AC-1=<command or file>: <result>" entries, keyed by criterion ID, in the order given. */
function keyedEntries(cr, values, flag) {
  return values.map((value) => {
    const m = EVIDENCE.exec(String(value));
    if (!m) {
      throw new AgdError(`Cannot close ${cr.id} (CR_CRITERIA_INVALID): ${flag} "${value}" does not start with a criterion ID. Write it as ${flag} "AC-1=<command or file>: <result>".`, { code: "CR_CRITERIA_INVALID" });
    }
    return { id: m[1].toUpperCase(), text: frontmatterSafe(m[2]) };
  });
}

/**
 * Evidence for met criteria and reasons for waived ones, as front-matter lists ("AC-1=…"), in criterion order.
 * A reason without "AC-n=" explains every waived criterion that has no reason of its own. With
 * verification.require_evidence, each met criterion needs evidence and each waived one a reason.
 */
function statedEvidence(cr, gov, known, stated, evidence, reasons, replay = []) {
  const { criteria_met: met = [], criteria_waived: waived = [] } = stated;
  const given = keyedEntries(cr, evidence, "--evidence");
  const replays = keyedEntries(cr, replay, "--replay");
  const notMet = (flag) => (e) => (known.includes(e.id) ? `${e.id} is not stated as met (${flag} proves a met criterion; explain a waived one with --reason)` : `${e.id} is not a criterion of ${cr.id}`);
  const wrong = [...given.filter((e) => !met.includes(e.id)).map(notMet("--evidence")), ...replays.filter((e) => !met.includes(e.id)).map(notMet("--replay"))];
  for (const e of replays) {
    try {
      if (!splitArgs(e.text).length) wrong.push(`--replay for ${e.id} has no arguments`);
    } catch (err) {
      wrong.push(`--replay for ${e.id}: ${err.message}`);
    }
  }
  const keyed = reasons.filter((r) => EVIDENCE.test(String(r)));
  const plain = reasons.filter((r) => !EVIDENCE.test(String(r))).map(frontmatterSafe).filter(Boolean);
  const why = keyedEntries(cr, keyed, "--reason");
  wrong.push(...why.filter((r) => !waived.includes(r.id)).map((r) => `${r.id} is not stated as waived`));
  if (plain.length && !waived.length) wrong.push("--reason explains waived criteria, and none is waived");
  if (wrong.length) {
    throw new AgdError(`Cannot close ${cr.id} (CR_CRITERIA_INVALID): ${[...new Set(wrong)].join("; ")}.`, { code: "CR_CRITERIA_INVALID" });
  }
  for (const id of waived) if (!why.some((r) => r.id === id)) why.push(...plain.map((text) => ({ id, text })));
  if (gov.verification?.require_evidence === true) {
    const noEvidence = met.filter((id) => !given.some((e) => e.id === id) && !replays.some((e) => e.id === id));
    const noReason = waived.filter((id) => !why.some((r) => r.id === id));
    if (noEvidence.length || noReason.length) {
      throw new AgdError(
        `Cannot close ${cr.id} as implemented (CR_EVIDENCE_MISSING): verification.require_evidence is on. Missing: ${[
          ...noEvidence.map((id) => `evidence for ${id} (--replay "${id}=<control CLI args>" or --evidence "${id}=<command or file>: <result>")`),
          ...noReason.map((id) => `a reason for waived ${id} (--reason "${id}=<why it was not delivered>")`),
        ].join("; ")}.`,
        { code: "CR_EVIDENCE_MISSING" },
      );
    }
  }
  // A replay is evidence too, recorded as such unless the criterion has evidence of its own.
  const recorded = [...given, ...replays.filter((e) => !given.some((g) => g.id === e.id)).map((e) => ({ id: e.id, text: `replay: ${e.text} (exit 0)` }))];
  const ordered = (entries) => known.flatMap((id) => entries.filter((e) => e.id === id).map((e) => `${e.id}=${e.text}`));
  return { criteria_evidence: ordered(recorded), criteria_waived_reasons: ordered(why), criteria_replay: ordered(replays) };
}

/**
 * Run each "AC-n=<args>" replay with verification.control_cli before anything is archived; the first failure
 * refuses the close (CR_REPLAY_FAILED). The args run are the ones stored (front-matter safe), so CI replays the same.
 */
function runReplays(root, gov, cr, replays) {
  const controlCli = String(gov.verification?.control_cli ?? "").trim();
  const timeoutSeconds = replayTimeoutSeconds(gov);
  for (const entry of replays) {
    const [, id, args] = EVIDENCE.exec(entry);
    const r = runReplay(root, controlCli, args, { timeoutSeconds });
    if (!r.ok) {
      throw new AgdError(
        `Cannot close ${cr.id} (CR_REPLAY_FAILED): the replay of ${id} failed. Command: ${r.command || `<control_cli> ${args}`} (run from the project root, no shell). Result: ${r.reason}. ` +
          `Nothing was archived. Fix the behaviour or the arguments and close again; the control CLI must exit 0 when the check passes.`,
        { code: "CR_REPLAY_FAILED" },
      );
    }
  }
}

/** Add block lists to a document's front matter: one quoted item per line, so commas and colons survive a re-read. */
function setFrontmatterLists(text, lists) {
  const present = Object.entries(lists).filter(([, items]) => items.length);
  if (!present.length) return text;
  let out = setFrontmatterFields(text, Object.fromEntries(present.map(([key]) => [key, null])));
  for (const [key, items] of present) out = out.replace(new RegExp(`^${key}: null$`, "m"), () => [`${key}:`, ...items.map((i) => `  - "${i}"`)].join("\n"));
  return out;
}

// Closing never runs ci.verification_command: "implemented" is a human statement about the criteria (met or
// waived), made by whoever closes. The command is evidence for the reviewer and runs in the gate
// ("agd verify --checks"), where a failure blocks the merge rather than the statement.
// `by: "agent"` is an agent close: allowed only with every criterion met and replayed (agentCloseProblems).
// The guard already enforces it before the shell runs; this is the same check again, inside the CLI.
export function closeChange(root, gov, id, { by, status = "implemented", note, met = [], waived = [], evidence = [], reasons = [], replay = [] }) {
  if (!by) throw new AgdError("Closing requires --by <name>");
  if (!CHANGE_STATES.archived.includes(status)) throw new AgdError(`Unknown close status "${status}"`);
  const cr = findChange(root, gov, id);
  if (cr.state !== "approved") throw new AgdError(`${id} is ${cr.state}; only approved changes can be closed as ${status}`);
  const pending = draftTargets(cr).length > 0 && !cr.meta.promoted_at;
  if (status === "implemented" && pending) throw new AgdError(`${id} has drafts that were never promoted. Run "agd change promote ${id}" first.`);
  const { criteria } = changeCriteria(cr);
  if (String(by).trim().toLowerCase() === AGENT_ACTOR) {
    const problems = agentCloseProblems(gov, criteria.map((c) => c.id), { status, met, waived, reasons, replay });
    if (problems.length) {
      throw new AgdError(
        `Cannot close ${id} as an agent (CR_AGENT_CLOSE_REFUSED): ${problems.join("; ")}. Nothing was archived. ` +
          `Give the human the close command instead: agd change close ${id} --met <ids> …`,
        { code: "CR_AGENT_CLOSE_REFUSED" },
      );
    }
    const uncommitted = uncommittedProblem(root, gov, cr);
    if (uncommitted) throw new AgdError(uncommitted, { code: "CR_AGENT_CLOSE_REFUSED" });
    by = AGENT_ACTOR;
  }
  if (!criteria.length && (met.length || waived.length || evidence.length || replay.length)) {
    throw new AgdError(`Cannot close ${id} (CR_CRITERIA_INVALID): it has no acceptance criteria, so --met/--waived/--evidence/--replay state nothing. Close it without them: agd change close ${id}`, { code: "CR_CRITERIA_INVALID" });
  }
  const stated = status === "implemented" && criteria.length ? statedCriteria(cr, criteria, met, waived) : {};
  const proof = status === "implemented" && criteria.length ? statedEvidence(cr, gov, criteria.map((c) => c.id), stated, evidence, reasons, replay) : {};
  if (proof.criteria_replay?.length) runReplays(root, gov, cr, proof.criteria_replay);
  const closed = move(cr, root, gov, "archived", { status, closed_by: by, closed_at: nowIso(), close_note: note ?? null, ...stated });
  if (!proof.criteria_evidence?.length && !proof.criteria_waived_reasons?.length && !proof.criteria_replay?.length) return closed;
  writeFileSync(closed.file, setFrontmatterLists(readFileSync(closed.file, "utf8"), proof));
  return readChange(closed.dir, closed.state, root);
}

/**
 * Files the working tree has outside the changes folder and .engineering/local/ that are not committed: tracked
 * modifications (staged or not), deletions and untracked files (ignored files excluded). Replays run on the working
 * tree while CI replays the commit, so an agent close needs this empty. null outside Git (nothing to compare with).
 */
export function uncommittedOutsideChanges(root, gov) {
  const out = git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { allowFail: true });
  if (out === null) return null;
  const changesDir = `${toPosix(gov.changes_dir ?? "changes").replace(/\/+$/, "")}/`;
  const skip = [changesDir, `${PATHS.local}/`];
  const files = [];
  const entries = out.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    const file = entry.slice(3);
    if (/^[RC]/.test(entry)) i++; // a rename or copy is followed by its source path
    if (!skip.some((prefix) => file.startsWith(prefix))) files.push(file);
  }
  return files;
}

function uncommittedSummary(files, max = 5) {
  return `${files.slice(0, max).join(", ")}${files.length > max ? ` and ${files.length - max} more` : ""}`;
}

/** The refusal of an agent close over an uncommitted implementation (empty when the tree is committed or not in Git). */
function uncommittedProblem(root, gov, cr) {
  const files = uncommittedOutsideChanges(root, gov);
  if (!files?.length) return null;
  const trailer = gov.change_control?.cr_trailer ?? "Change-Request";
  return (
    `Cannot close ${cr.id} as an agent (CR_AGENT_CLOSE_REFUSED): the implementation is not committed ` +
    `(${files.length} file(s) outside ${toPosix(gov.changes_dir ?? "changes")}/: ${uncommittedSummary(files)}). ` +
    `The replays would prove the working tree, but CI replays the commit. Nothing was archived: ` +
    `commit the implementation first (git add <files> && git commit -m "<type>: <summary>" -m "${trailer}: ${cr.id}"), then close again.`
  );
}

/** The CLI's warning for a human close over uncommitted files (null when there are none); `exclude`: paths the close commit adds. */
export function uncommittedWarning(root, gov, exclude = []) {
  const files = uncommittedOutsideChanges(root, gov)?.filter((f) => !exclude.includes(f));
  if (!files?.length) return null;
  return `uncommitted files outside ${toPosix(gov.changes_dir ?? "changes")}/: ${uncommittedSummary(files)}. Commit them before the close commit: CI replays and checks the committed code.`;
}

export function activeChange(root) {
  const file = path.join(root, PATHS.activeChange);
  if (!existsSync(file)) return null;
  try {
    return readJsonc(file);
  } catch {
    return null;
  }
}

export function startChange(root, gov, id, { by }) {
  const cr = findChange(root, gov, id);
  if (cr.state !== "approved") throw new AgdError(`${id} is ${cr.state}; only approved changes can be started`);
  const value = { id, title: cr.meta.title, started_at: nowIso(), started_by: by ?? null };
  writeJson(path.join(root, PATHS.activeChange), value);
  return value;
}

export function stopChange(root) {
  rmSync(path.join(root, PATHS.activeChange), { force: true });
}
