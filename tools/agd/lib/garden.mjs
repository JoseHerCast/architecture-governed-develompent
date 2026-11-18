// The gardener: aggregate, per component, the mistakes agd already records (guard denials, restored files,
// acknowledged acceptances, waived criteria, exceptions to architecture rules, reverts, lint suppressions, failed
// CI runs imported with agd ci import) and
// suggest the rung of the correction ladder that would turn each recurring mistake into a rule.
// Read-only and deterministic: same inputs, same output. It suggests; a human approves any rule it leads to.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { languageOf, loadRules } from "./archrules.mjs";
import { DEFAULT_GOVERNANCE, PATHS, loadBaseline, loadComponents } from "./config.mjs";
import { changeScope, listChanges } from "./changes.mjs";
import { failedCiRuns, loadCiResults } from "./ci.mjs";
import { isGovernedImplementation } from "./docsplan.mjs";
import { git, isGitRepo } from "./git.mjs";
import { literalPrefix, matchAny } from "./glob.mjs";
import { isEditAction } from "./policy.mjs";
import { parseSince } from "./routing.mjs";
import { describeTrust, formatTrust, revertCommits, trustReport } from "./trust.mjs";
import { AgdError, relPath } from "./util.mjs";

export const UNMAPPED = "(unmapped)";
export const DEFAULT_SUPPRESSION_PATTERNS = DEFAULT_GOVERNANCE.garden.suppression_patterns;

/**
 * Every signal, its weight in the score and where it comes from. "local": .engineering/local/ (not versioned,
 * this clone only). "repository": versioned files and Git history, the same on every clone.
 * score = Σ weight × count. Heavier weights mark mistakes that already cost a human decision or a rework.
 */
export const SIGNALS = [
  { key: "denied", weight: 1, source: "local", label: "guard denials (governance.jsonl, event denied)" },
  { key: "restored", weight: 2, source: "local", label: "protected files the guard restored after a shell command" },
  { key: "outside", weight: 1, source: "local", label: "edits outside the paths declared in the preflight" },
  { key: "routing", weight: 1, source: "local", label: "model requests outside the agent's role (routing.jsonl)" },
  { key: "ack", weight: 2, source: "repository", label: "acceptances that needed --ack (baseline.json history)" },
  { key: "waived", weight: 3, source: "repository", label: "acceptance criteria waived when the change request closed" },
  { key: "dropped", weight: 1, source: "repository", label: "change requests closed as rejected or withdrawn" },
  { key: "except", weight: 3, source: "repository", label: "except entries of the architecture rules" },
  { key: "revert", weight: 3, source: "repository", label: "revert commits" },
  { key: "suppression", weight: 2, source: "repository", label: "lint suppressions added to code" },
  { key: "ci_failed", weight: 2, source: "repository", label: "failed CI runs of a change request (ci-results.json)" },
];

/** The correction ladder: from the narrowest deterministic check to a human. */
export const RUNGS = {
  architecture: { name: "architecture rule", where: "docs/architecture/rules.json (forbid_*, allow_only_*, fewer except)" },
  lint: { name: "lint/static check", where: "the project's linter or type checker, run by ci.verification_command" },
  contract: { name: "contract", where: "a CT-n contract (docs/contracts/) and acceptance criteria that cite it" },
  skill: { name: "skill/prompt", where: ".opencode/skills/** or .opencode/agents/** (human-only)" },
  review: { name: "human review", where: ".github/CODEOWNERS (human-only)" },
};

// Dominant signal -> rung. A denial of the architecture guard is a contested boundary; any other denial,
// a restored file or an edit outside the declared paths means the agent does not know the rule.
const RUNG_BY_SIGNAL = {
  denied: "skill",
  restored: "skill",
  outside: "skill",
  routing: "review",
  ack: "review",
  waived: "contract",
  dropped: "review",
  except: "architecture",
  revert: "contract",
  suppression: "lint",
  // CI caught a broken behaviour after the agent said it was done: pin the behaviour where the agent reads it
  // before writing (a contract cited by acceptance criteria), like a revert. The check itself already exists.
  ci_failed: "contract",
};

const MAX_PATHS = 5;

function readJsonl(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

const hasWildcard = (glob) => /[*?{[]/.test(glob);
/** Two globs can match a common path: one literal prefix extends the other. */
const globsOverlap = (a, b) => {
  const pa = literalPrefix(String(a));
  const pb = literalPrefix(String(b));
  return pa.startsWith(pb) || pb.startsWith(pa);
};

/**
 * Lint suppressions in the added lines of a unified diff (`git diff`/`git log -p`), in governed code files only.
 * Patterns are literal, case-sensitive substrings (garden.suppression_patterns). Returns [{ file, pattern, line }].
 */
export function suppressionsInDiff(gov, diffText) {
  const patterns = gov.garden?.suppression_patterns ?? DEFAULT_SUPPRESSION_PATTERNS;
  const out = [];
  let file = null;
  let header = false;
  for (const line of String(diffText).split("\n")) {
    if (line.startsWith("diff --git ")) {
      header = true;
      file = null;
      continue;
    }
    if (header) {
      if (line.startsWith("+++ ")) {
        const target = line.slice(4).trim();
        file = target === "/dev/null" ? null : target.replace(/^b\//, "");
        header = false;
      }
      continue;
    }
    if (!file || !line.startsWith("+") || !isGovernedImplementation(gov, file)) continue;
    const text = line.slice(1).trim();
    for (const pattern of patterns) if (text.includes(pattern)) out.push({ file, pattern, line: text });
  }
  return out;
}

/** Suppressions added between two refs (the CI gate). */
export function suppressionsAdded(root, gov, base, head = "HEAD") {
  const diff = git(root, ["-c", "core.quotePath=false", "diff", "--no-renames", "--no-color", "-U0", base, head], { allowFail: true }) ?? "";
  return suppressionsInDiff(gov, diff);
}

/**
 * The gardener's report. options: { since: "30d" | "2026-10-01" | ISO, component, threshold, now (epoch ms), local }.
 * local: false leaves out this machine's logs (.engineering/local/), so the report is the same on every clone (agd metrics).
 * Returns { period, threshold, weights, sources, components[], findings[], rules }; nothing is written.
 */
export function gardenReport(root, gov, { since, component, threshold, now = Date.now(), local = true } = {}) {
  const from = since ? sinceTime(String(since), now) : 0;
  if (since && !from) throw new AgdError(`Invalid --since "${since}": use a duration (7d, 12h, 2w) or a date (2026-10-01)`);
  const inPeriod = (ts) => !from || Date.parse(ts) >= from;
  const components = loadComponents(root, gov).components.filter((c) => c?.id);
  const names = [...components.map((c) => c.id), UNMAPPED];
  if (component && !names.includes(component)) throw new AgdError(`Unknown component "${component}". Components: ${names.join(", ")}`);

  // Every mistake is an event with its time: the period filters the table, the rule windows may reach before it.
  const history = loadBaseline(root).history ?? [];
  const settings = ruleSettings(gov);
  const additions = ruleAdditions(history);
  const earliest = Math.min(...additions.map((a) => Date.parse(a.at) - settings.window_days * DAY));
  const collectFrom = from && Number.isFinite(earliest) ? Math.min(from, earliest) : from;
  const inCollect = (ts) => !collectFrom || Date.parse(ts) >= collectFrom;
  const events = [];
  const add = (id, signal, { file, code, cr, crs, at, rules } = {}) => events.push({ id, signal, file, code, cr, crs, at, rules });

  const ofFile = (file) => components.find((c) => matchAny(file, [c.paths ?? []].flat()))?.id ?? UNMAPPED;
  const ofGlobs = (globs) => {
    const hit = components.filter((c) => [c.paths ?? []].flat().some((p) => globs.some((g) => globsOverlap(p, g)))).map((c) => c.id);
    return hit.length ? hit : [UNMAPPED];
  };
  const ofPattern = (glob) => (hasWildcard(glob) ? ofGlobs([glob]) : [ofFile(glob)]);
  const changes = listChanges(root, gov);
  const scopeOf = new Map(changes.map((c) => [c.id, changeScope(c.meta)]));
  const ofChange = (id) => ofGlobs(scopeOf.get(id) ?? []);

  // Local machine: the guard's audit logs.
  for (const e of local ? readJsonl(path.join(root, PATHS.governanceLog)) : []) {
    if (!inCollect(e.ts)) continue;
    const at = e.ts;
    if (e.event === "denied") {
      const files = e.file ? [e.file] : isEditAction(e.action) ? [e.resources ?? []].flat().map((r) => relPath(root, String(r))).filter((r) => r && r !== ".") : [];
      // A denial about a component (AGD_PARALLEL_NOT_TRUSTED) names it; the others are attributed by file.
      const ids = files.length ? [...new Set(files.map(ofFile))] : names.includes(e.component) ? [e.component] : [UNMAPPED];
      // The architecture guard names the rules the edit broke: the rule a fixture should pin, or proof a rule works.
      const broke = e.code === ARCH_DENIAL ? [e.rules ?? []].flat().map(String).filter(Boolean) : undefined;
      for (const id of ids) add(id, "denied", { file: files.find((f) => ofFile(f) === id), code: e.code ?? "denied", at, rules: broke });
    } else if (e.event === "shell.protected_change" && !e.kept_committed && !e.kept_human_command) {
      for (const file of [...(e.restored ?? []), ...(e.removed ?? []), ...(e.unrestorable ?? [])]) add(ofFile(file), "restored", { file, at });
    } else if (e.event === "preflight.outside_paths" && e.file) {
      add(ofFile(e.file), "outside", { file: e.file, at });
    }
  }
  for (const e of local ? readJsonl(path.join(root, PATHS.routingLog)) : []) {
    if (e.event !== "model.request" || !inCollect(e.ts) || !(e.status === "violation" || e.blocked)) continue;
    for (const id of e.cr ? ofChange(e.cr) : [UNMAPPED]) add(id, "routing", { code: e.agent ? `agent ${e.agent}` : undefined, cr: e.cr, at: e.ts });
  }

  // Repository: baseline history, closed change requests, rules.json.
  const exceptAddedAt = new Map();
  for (const h of history) {
    for (const x of h.rules?.except_added ?? []) exceptAddedAt.set(`${x.rule}\n${x.pattern}`, h.at);
    if (h.acknowledged?.length && inCollect(h.at)) for (const id of ofChange(h.change)) add(id, "ack", { cr: h.change, at: h.at });
  }
  for (const cr of changes.filter((c) => c.state === "archived")) {
    if (!inCollect(cr.meta.closed_at)) continue;
    const ids = ofChange(cr.id);
    const at = cr.meta.closed_at;
    if (cr.meta.status === "rejected" || cr.meta.status === "withdrawn") for (const id of ids) add(id, "dropped", { cr: cr.id, code: cr.meta.status, at });
    for (const criterion of [cr.meta.criteria_waived ?? []].flat()) for (const id of ids) add(id, "waived", { cr: cr.id, code: `${cr.id}/${criterion}`, at });
  }
  let rules = [];
  try {
    rules = loadRules(root, gov).rules;
  } catch {
    // An unreadable rules.json is reported by "agd verify"; the gardener counts what it can read.
  }
  for (const rule of rules) {
    for (const pattern of [rule.except ?? []].flat().map(String)) {
      // Dated by the acceptance that added it; an undated one counts only without a period.
      const at = exceptAddedAt.get(`${rule.id}\n${pattern}`);
      for (const id of ofPattern(pattern)) add(id, "except", { file: pattern, code: rule.id, at });
    }
  }

  // Repository: CI results imported by a human (agd ci import). Unattributed runs belong to no component.
  for (const r of failedCiRuns(root, { since: collectFrom })) for (const id of ofChange(r.cr)) add(id, "ci_failed", { cr: r.cr, code: r.name ? `CI ${r.name}` : undefined, at: r.at });
  const ciRuns = (() => {
    try {
      return loadCiResults(root).runs.length;
    } catch {
      return null;
    }
  })();

  // Repository: Git history (committer date).
  const git_ = isGitRepo(root);
  if (git_) {
    const period = collectFrom ? [`--since=${new Date(collectFrom).toISOString()}`] : [];
    const reverts = revertCommits(root, gov, { since: collectFrom });
    const dates = new Map();
    if (reverts.length) {
      const shown = git(root, ["show", "-s", "--format=%H %cI", ...reverts.map((r) => r.sha)], { allowFail: true }) ?? "";
      for (const line of shown.split("\n")) if (line.trim()) dates.set(line.split(" ")[0], line.split(" ")[1]);
    }
    for (const { sha, crs, files: touched } of reverts) {
      const files = touched.filter((f) => isGovernedImplementation(gov, f));
      for (const id of new Set(files.map(ofFile))) add(id, "revert", { file: files.find((f) => ofFile(f) === id), cr: crs[0], crs: crs.slice(1), at: dates.get(sha) });
    }
    const patch = git(root, ["-c", "core.quotePath=false", "log", "--no-merges", "--no-renames", "--no-color", "-p", "-U0", "--format=%x01%H %cI", ...period], { allowFail: true }) ?? "";
    for (const chunk of patch.split("\x01").filter(Boolean)) {
      const nl = chunk.indexOf("\n");
      const at = (nl < 0 ? chunk : chunk.slice(0, nl)).trim().split(" ")[1];
      for (const s of suppressionsInDiff(gov, nl < 0 ? "" : chunk.slice(nl + 1))) add(ofFile(s.file), "suppression", { file: s.file, code: s.pattern, at });
    }
  }

  const rows = new Map(names.map((id) => [id, { component: id, counts: Object.fromEntries(SIGNALS.map((s) => [s.key, 0])), paths: new Map(), codes: new Map(), rules: new Map(), unruled: 0, crs: new Set() }]));
  const ruleIds = new Set(rules.map((r) => String(r?.id ?? "")).filter(Boolean));
  for (const e of events) {
    if (!inPeriod(e.at)) continue;
    const r = rows.get(e.id);
    r.counts[e.signal]++;
    if (e.file) r.paths.set(e.file, (r.paths.get(e.file) ?? 0) + 1);
    if (e.code) r.codes.set(e.code, (r.codes.get(e.code) ?? 0) + 1);
    for (const id of e.rules ?? []) r.rules.set(id, (r.rules.get(id) ?? 0) + 1);
    // An architecture denial that names no rule, or one rules.json no longer has, is not proof that a rule works.
    if (e.rules && (!e.rules.length || e.rules.some((id) => !ruleIds.has(id)))) r.unruled++;
    for (const cr of [e.cr, ...(e.crs ?? [])]) if (cr) r.crs.add(cr);
  }

  const weights = Object.fromEntries(SIGNALS.map((s) => [s.key, s.weight]));
  const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  // Trust has its own window (trust.window_days), not --since, and repository data only: CI computes the same value.
  const trust = trustReport(root, gov, { components });
  const trustOf = new Map(trust.components.map((t) => [t.component, t]));
  const list = [...rows.values()]
    .filter((r) => !component || r.component === component)
    .map((r) => ({
      component: r.component,
      score: SIGNALS.reduce((n, s) => n + s.weight * r.counts[s.key], 0),
      trust: trustView(trustOf.get(r.component), trust.settings),
      counts: r.counts,
      evidence: {
        paths: [...r.paths].map(([p, count]) => ({ path: p, count })).sort((a, b) => b.count - a.count || byName(a.path, b.path)),
        codes: Object.fromEntries([...r.codes].sort(([a], [b]) => byName(a, b))),
        rules: Object.fromEntries([...r.rules].sort(([a], [b]) => byName(a, b))),
        crs: [...r.crs].sort(),
      },
    }))
    .sort((a, b) => b.score - a.score || byName(a.component, b.component));
  const min = Number(threshold ?? gov.garden?.min_score ?? DEFAULT_GOVERNANCE.garden.min_score);
  const unruled = new Map([...rows.values()].map((r) => [r.component, r.unruled]));
  const findings = list.filter((c) => c.score > 0 && c.score >= min).map((c) => finding(c, components, gov, rules, unruled.get(c.component)));
  // Rule effectiveness: the rules added in the period (all of them without one), in the components they reach.
  const ruleItems = additions
    .filter((a) => inPeriod(a.at))
    .map((a) => {
      const rule = rules.find((r) => String(r?.id) === a.rule);
      const globs = [rule?.from ?? []].flat().map(String);
      const reach = globs.length ? ofGlobs(globs) : ofChange(a.change);
      return ruleEffect({ ...a, components: reach, components_from: globs.length ? "rule" : "change scope" }, events, weights, settings, now);
    })
    .filter((r) => !component || r.components.includes(component));
  // Not a signal (the score is unchanged): a reader should know that "met" was stated, not proved.
  const notes = gov.verification?.require_evidence === true ? [] : evidenceNote(changes.filter((c) => c.state === "archived" && c.meta.status === "implemented" && inPeriod(c.meta.closed_at)));
  return {
    period: { since: from ? new Date(from).toISOString() : null },
    threshold: min,
    notes,
    weights,
    sources: {
      repository: [`${PATHS.baseline} (history)`, `${gov.changes_dir}/archived/ (closed change requests)`, `${gov.normative?.architecture_rules ?? "rules.json"} (except)`, git_ ? "Git history (reverts, suppressions)" : "Git history (absent: not a Git repository)", ciRuns === null ? `${PATHS.ciResults} (unreadable)` : existsSync(path.join(root, PATHS.ciResults)) ? `${PATHS.ciResults} (${ciRuns} runs)` : `${PATHS.ciResults} (absent: agd ci import)`],
      local: local ? [PATHS.governanceLog, PATHS.routingLog].map((f) => (existsSync(path.join(root, f)) ? f : `${f} (absent)`)) : [],
    },
    trust: { settings: trust.settings, lever: trust.lever },
    components: list,
    findings,
    narrowing: list.filter((c) => c.trust.level === "restricted" && c.component !== UNMAPPED).map((c) => narrowing(c, components, gov)),
    rules: { settings, items: ruleItems },
  };
}

const DAY = 86400e3;
const ARCH_DENIAL = "AGD_ARCHITECTURE_VIOLATION";
const MAX_UNPROVED = 5;

/**
 * The note on criteria closed without proof (verification.require_evidence false). A met criterion is proved by a
 * criteria_evidence or a criteria_replay entry; the note names the ones with neither. Without any implemented change
 * request in the period it still warns about the setting. [] when every met criterion is proved.
 */
function evidenceNote(implemented) {
  const flat = (v) => [v ?? []].flat().filter(Boolean).map(String);
  const unproved = [];
  for (const cr of implemented) {
    const proved = new Set([...flat(cr.meta.criteria_evidence), ...flat(cr.meta.criteria_replay)].map((e) => /^\s*(AC-\d+)\s*=/i.exec(e)?.[1]?.toUpperCase()).filter(Boolean));
    for (const id of flat(cr.meta.criteria_met)) if (!proved.has(id.toUpperCase())) unproved.push(`${cr.id}/${id}`);
  }
  if (implemented.length && !unproved.length) return [];
  const more = unproved.length > MAX_UNPROVED ? ` and ${unproved.length - MAX_UNPROVED} more` : "";
  const which = unproved.length ? ` (${unproved.slice(0, MAX_UNPROVED).join(", ")}${more})` : "";
  return [`criteria are closed without recorded evidence${which} (verification.require_evidence is false; --evidence or --replay proves one): a met criterion is a statement, not a proof`];
}

/** --since: a duration counted back from `now`, or a date. 0 when it is neither. */
function sinceTime(value, now) {
  const m = /^(\d+)([hdw])$/.exec(value);
  if (!m) return parseSince(value);
  return now - Number(m[1]) * { h: 3600e3, d: DAY, w: 7 * DAY }[m[2]];
}

/** The rule-effectiveness settings (garden.rule_* in governance.json), with their defaults. */
function ruleSettings(gov) {
  const d = DEFAULT_GOVERNANCE.garden;
  const num = (v, fallback) => (v !== undefined && v !== null && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : fallback);
  return {
    window_days: num(gov.garden?.rule_window_days, d.rule_window_days),
    min_days: num(gov.garden?.rule_min_days, d.rule_min_days),
    min_events: num(gov.garden?.rule_min_events, d.rule_min_events),
  };
}

/**
 * Architecture rules each acceptance added (history[].rules.added), in history order: [{ rule, change, version, at }].
 * Rules a baseline took as accepted when its rule registry was seeded (older agd) were never "added", so they are absent.
 */
export function ruleAdditions(history) {
  return (history ?? []).flatMap((h) => (Number.isNaN(Date.parse(h.at)) ? [] : [h.rules?.added ?? []].flat().map((rule) => ({ rule: String(rule), change: h.change, version: h.version, at: h.at }))));
}

/**
 * Mistakes in the rule's components in two equal windows, [at − w, at) and [at, at + w), where w is the time since the
 * rule, at most settings.window_days. Events of the change request that added the rule are left out (its own --ack).
 */
function ruleEffect(item, events, weights, settings, now) {
  const t = Date.parse(item.at);
  const elapsed = Math.max(0, now - t);
  const w = Math.min(elapsed, settings.window_days * DAY);
  const reach = new Set(item.components);
  const window = (start, end) => {
    const hit = events.filter((e) => reach.has(e.id) && e.cr !== item.change && Date.parse(e.at) >= start && Date.parse(e.at) < end);
    return { from: new Date(start).toISOString(), to: new Date(end).toISOString(), score: hit.reduce((n, e) => n + weights[e.signal], 0), events: hit.length };
  };
  const before = window(t - w, t);
  const after = window(t, t + w);
  const days = (ms) => Math.round((ms / DAY) * 10) / 10;
  let verdict;
  let why;
  if (days(elapsed) < settings.min_days) {
    verdict = "too early";
    why = `${days(elapsed)} day(s) since the rule, fewer than garden.rule_min_days (${settings.min_days})`;
  } else if (before.events < settings.min_events) {
    verdict = "too early";
    why = `${before.events} event(s) in the ${days(w)} day(s) before the rule, fewer than garden.rule_min_events (${settings.min_events}): nothing to compare yet`;
  } else {
    verdict = after.score <= before.score / 2 ? "effective" : after.score > before.score ? "worse" : "no change";
    const tail = { effective: "halved or better", worse: "more mistakes after the rule", "no change": "less than halved" }[verdict];
    why = `score ${before.score} → ${after.score} in the ${days(w)} day(s) before and after: ${tail}`;
  }
  return { rule: item.rule, change: item.change, version: item.version, at: item.at, components: item.components, components_from: item.components_from, window_days: days(w), before, after, verdict, why };
}

/** The trust of one component as the report shows it. */
function trustView(t, settings) {
  return { value: t.trust, clean: t.clean, total: t.total, level: t.level, restricted_by_governance: t.restricted_by_governance, summary: describeTrust(t, settings), evidence: t.evidence };
}

/**
 * The narrow road for a restricted component, in order: make the bad pattern impossible (allow_only), make each
 * change smaller (scope), pin the boundary (contract), and only then take the code away from agents.
 */
function narrowing(c, components, gov) {
  const comp = components.find((x) => x.id === c.component);
  const paths = [comp?.paths ?? []].flat();
  const scope = paths.join(",");
  const listed = [...new Set([...[gov.restricted_components ?? []].flat(), c.component])];
  return {
    component: c.component,
    trust: c.trust.value,
    summary: c.trust.summary,
    steps: [
      {
        step: "allow_only rule",
        what: `in ${gov.normative?.architecture_rules ?? "rules.json"}, a rule from ${scope || c.component} with allow_only_paths / allow_only_modules: what this code may depend on, so the wrong dependency cannot be written`,
        next: `agd change new "Narrow: allow_only rule for ${c.component}" --type structural --scope "${scope}"`,
      },
      {
        step: "narrower scope",
        what: `change requests on ${c.component} with a --scope of one file or folder, not ${scope || "the whole component"}: less code per change, each one reviewable`,
        next: `agd change new "<title>" --scope "<one file or folder under ${paths[0] ?? c.component}>"`,
      },
      {
        step: "contract",
        what: `a CT-n contract at the boundary of ${c.component} (${gov.normative?.contracts_dir ?? "docs/contracts"}/) and acceptance criteria that cite it`,
        next: `agd change new "Narrow: contract at the boundary of ${c.component}" --type structural --scope "${scope}"`,
      },
      {
        step: "restricted_components",
        what: `last resort (human-only edit): agents may no longer write ${scope || c.component}; they propose, the human writes`,
        next: c.trust.restricted_by_governance ? `(done) ${c.component} is already in restricted_components` : `(human) edit .engineering/governance.json, then run agd configure`,
        edit: `"restricted_components": ${JSON.stringify(listed)}`,
      },
    ],
  };
}

/** The rung a component's evidence points to, why, and the exact next step. Advice only. */
function finding(c, components, gov, rules = [], unruled = 0) {
  // Weighted evidence per rung; the largest wins, ties in ladder order (the narrowest deterministic check first).
  const weight = Object.fromEntries(SIGNALS.map((s) => [s.key, s.weight]));
  const archDenials = c.evidence.codes[ARCH_DENIAL] ?? 0;
  const evidence = Object.fromEntries(Object.keys(RUNGS).map((k) => [k, []]));
  for (const s of SIGNALS) {
    const n = s.key === "denied" ? c.counts.denied - archDenials : c.counts[s.key];
    if (n > 0) evidence[RUNG_BY_SIGNAL[s.key]].push({ n, w: s.weight, text: `${n} × ${s.label}` });
  }
  if (archDenials > 0) evidence.architecture.unshift({ n: archDenials, w: weight.denied, text: `${archDenials} × denials of the architecture guard (${ARCH_DENIAL})` });
  const total = (k) => evidence[k].reduce((sum, e) => sum + e.n * e.w, 0);
  const key = Object.keys(RUNGS).reduce((best, k) => (total(k) > total(best) ? k : best));
  const rung = RUNGS[key];
  const comp = components.find((x) => x.id === c.component);
  const paths = comp ? [comp.paths ?? []].flat() : c.evidence.paths.slice(0, MAX_PATHS).map((p) => p.path);
  const scope = paths.join(",");
  // The architecture evidence is only denials, each by a rule rules.json has: that rule already stops the mistake.
  // Nothing new to write; keep the mistake as a regression fixture so the rule cannot be loosened silently.
  const working = key === "architecture" && archDenials > 0 && unruled === 0 && evidence.architecture.length === 1 ? Object.keys(c.evidence.rules ?? {}) : [];
  const fixture = key === "architecture" ? fixtureSkeleton(c, rules, scope, evidence[key].map((e) => e.text).join("; ")) : null;
  let why = evidence[key].map((e) => e.text).join("; ");
  let next;
  if (working.length) {
    why += `; ${working.join(", ")} stopped every attempt: the rule works`;
    next = `(human) keep the mistake as a regression fixture: ${fixture.command}`;
  } else if (key === "skill") next = `(human) update the skill or agent prompt that covers ${c.component} with this evidence: agd garden --component "${c.component}" --json`;
  else if (key === "review") next = `(human) require review of ${scope || c.component} in .github/CODEOWNERS (${(gov.owners ?? [])[0] ?? "@owner"})`;
  else next = `agd change new "Garden: ${rung.name} for ${c.component}" --type structural --scope "${scope}"`;
  return {
    component: c.component,
    score: c.score,
    rung: rung.name,
    where: rung.where,
    why,
    evidence: { ...c.evidence, paths: c.evidence.paths.slice(0, MAX_PATHS) },
    next,
    ...(working.length ? { rule_working: working } : {}),
    ...(fixture ? { fixture } : {}),
    ...(comp ? {} : { note: `These paths belong to no component: map them in ${gov.normative?.components ?? "components.json"} so they are measured.` }),
  };
}

export const FIXTURE_FILE_PLACEHOLDER = "<the import that broke the rule, copied from this file>\n";

/**
 * The regression fixture an architecture-rule finding should leave behind once its rule is accepted: the offending
 * files (paths the import checker reads, outside the rule's except) with a placeholder for the import. The rule is the
 * one the evidence names most often (the rules of the architecture denials plus the rules of except entries; ties by
 * id), or a placeholder for the rule the change request will add. One fixture checks one rule.
 */
function fixtureSkeleton(c, rules, scope, why) {
  const ids = new Set(rules.map((r) => String(r?.id ?? "")).filter(Boolean));
  const named = new Map();
  for (const [id, n] of [...Object.entries(c.evidence.rules ?? {}), ...Object.entries(c.evidence.codes)]) if (ids.has(id)) named.set(id, (named.get(id) ?? 0) + n);
  const ruleId = [...named].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0))[0]?.[0];
  const rule = ruleId ? rules.find((r) => String(r.id) === ruleId) : null;
  const paths = c.evidence.paths.map((p) => p.path).filter((p) => !hasWildcard(p) && languageOf(p) && !(rule && matchAny(p, [rule.except ?? []].flat().map(String))));
  const files = paths.length ? paths.slice(0, 3) : [`<a file under ${scope || c.component}>`];
  const slug = `${c.component}-${ruleId ?? "rule"}`.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "");
  const file = `${PATHS.ruleFixtures}/${slug}.json`;
  const arg = /^[\w.-]+$/.test(c.component) ? c.component : JSON.stringify(c.component);
  return {
    file,
    content: {
      rule: ruleId ?? "<AR-n: the rule the change request adds>",
      files: Object.fromEntries(files.map((f) => [f, FIXTURE_FILE_PLACEHOLDER])),
      expect: "violation",
      note: `agd garden, ${c.component}: ${why}`,
    },
    command: `agd garden --fixture ${arg} > ${file}`,
  };
}

/** Plain-text report: the table, the score formula, and the findings. */
export function renderGarden(report) {
  const lines = ["agd garden: where agents fail, per component"];
  lines.push(`Period: ${report.period.since ? `since ${report.period.since}` : "all recorded history"}`);
  lines.push(`Repository (versioned, same on every clone): ${report.sources.repository.join(" · ")}`);
  lines.push(`Local machine (not versioned, this clone only): ${report.sources.local.join(" · ")}`);
  lines.push("");
  const head = ["component", "score", "trust", "level", ...SIGNALS.map((s) => s.key)];
  const body = report.components.map((c) => [c.component, String(c.score), formatTrust(c.trust.value), c.trust.level, ...SIGNALS.map((s) => String(c.counts[s.key]))]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
  const left = new Set([0, 3]);
  const fmt = (r) => r.map((x, i) => (left.has(i) ? x.padEnd(widths[i]) : x.padStart(widths[i]))).join("  ").trimEnd();
  lines.push(fmt(head), ...body.map(fmt));
  lines.push("");
  lines.push(`Score = ${SIGNALS.map((s) => `${s.weight}·${s.key}`).join(" + ")}`);
  const ts = report.trust.settings;
  lines.push(
    `Trust = clean / implemented change requests that reached the component (last ${ts.window_days} days, at least the last ${ts.min_crs}; fewer: unknown). ` +
      `Level: parallel ≥ ${ts.parallel_min} with a verification lever (${report.trust.lever ? "present" : "absent: verification.control_cli or ci.verification_command"}), restricted < ${ts.solo_min}, otherwise solo.`,
  );
  lines.push("");
  if (!report.findings.length) lines.push(`No component reaches the threshold (score ≥ ${report.threshold}).`);
  else {
    lines.push(`Findings (score ≥ ${report.threshold}):`);
    for (const f of report.findings) {
      lines.push(`- ${f.component} (score ${f.score}): ${f.rung}, in ${f.where}`);
      lines.push(`  why: ${f.why}`);
      const codes = Object.entries(f.evidence.codes).map(([k, n]) => `${k} ×${n}`);
      if (codes.length) lines.push(`  codes and patterns: ${codes.join(", ")}`);
      const ruled = Object.entries(f.evidence.rules ?? {}).map(([k, n]) => `${k} ×${n}`);
      if (ruled.length) lines.push(`  rules the denials named: ${ruled.join(", ")}`);
      if (f.evidence.crs.length) lines.push(`  change requests: ${f.evidence.crs.join(", ")}`);
      if (f.evidence.paths.length) lines.push(`  paths: ${f.evidence.paths.map((p) => `${p.path} (${p.count})`).join(", ")}`);
      if (f.note) lines.push(`  note: ${f.note}`);
      lines.push(`  next: ${f.next}`);
      if (f.fixture) {
        lines.push(`  fixture skeleton: ${JSON.stringify(f.fixture.content)}`);
        const when = f.rule_working ? "the rule is already accepted" : "once the rule is accepted";
        lines.push(`  fixture: ${f.fixture.command}   (human, ${when}: replace the placeholders; agd verify --checks then fails if the rule stops catching it)`);
      }
    }
  }
  if (report.narrowing?.length) {
    lines.push("", `Narrow road (restricted: trust < ${ts.solo_min}; in this order, each one a human decision):`);
    for (const n of report.narrowing) {
      lines.push(`- ${n.component}: ${n.summary}`);
      n.steps.forEach((s, i) => {
        lines.push(`  ${i + 1}. ${s.step}: ${s.what}`);
        lines.push(`     next: ${s.next}`);
        if (s.edit) lines.push(`     edit: ${s.edit}`);
      });
    }
  }
  const rs = report.rules;
  if (rs) {
    lines.push("", `Rules (score of their components in equal windows before and after the acceptance that added them; window ≤ ${rs.settings.window_days} days):`);
    if (!rs.items.length) lines.push("No architecture rule was added in the baseline history (in this period).");
    for (const r of rs.items) lines.push(`- ${r.rule} (${r.change}, ${r.at.slice(0, 10)}, ${r.components.join(", ")}${r.components_from === "rule" ? "" : " by change scope"}): ${r.verdict}: ${r.why}`);
  }
  lines.push("");
  for (const n of report.notes ?? []) lines.push(`Note: ${n}.`);
  lines.push("Advice only: agd garden writes nothing. A finding becomes a rule only through a change request a human approves.");
  return lines.join("\n");
}
