// Trust before parallelism: how often the implemented change requests that reached a component closed clean,
// computed from repository data only (closed change requests, baseline history, Git history, imported CI results), so every clone and CI
// get the same value. The level it gives (parallel, solo, restricted) decides whether agents may delegate in parallel there.
import { DEFAULT_GOVERNANCE, loadBaseline, loadComponents } from "./config.mjs";
import { changeScope, findChange, listChanges } from "./changes.mjs";
import { failedRunsByChange } from "./ci.mjs";
import { git, isGitRepo } from "./git.mjs";
import { literalPrefix } from "./glob.mjs";

export const UNMAPPED = "(unmapped)";
export const LEVELS = ["parallel", "solo", "restricted"];
const DAY = 86400e3;

/** What each level lets an agent do, in one sentence (agd plan, the work order, the docs). */
export const LEVEL_EFFECT = {
  parallel: "subagents may run in parallel on it",
  solo: "one subagent at a time (the guard denies a second concurrent delegation)",
  restricted: "one subagent at a time; write its code in small steps and have the human review each step before the next",
};

/** trust.* with defaults, as numbers. */
export function trustSettings(gov) {
  const d = DEFAULT_GOVERNANCE.trust;
  const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  const t = gov.trust ?? {};
  return { window_days: num(t.window_days, d.window_days), min_crs: Math.max(1, Math.floor(num(t.min_crs, d.min_crs))), parallel_min: num(t.parallel_min, d.parallel_min), solo_min: num(t.solo_min, d.solo_min) };
}

/** A way to prove behaviour against the running app or a test suite: verification.control_cli or ci.verification_command. */
export function hasVerificationLever(gov) {
  return Boolean(String(gov.verification?.control_cli ?? "").trim() || String(gov.ci?.verification_command ?? "").trim());
}

/** parallel: trust >= parallel_min and a verification lever. restricted: trust < solo_min. Otherwise (or unknown) solo. */
export function componentLevel(gov, trust) {
  const s = trustSettings(gov);
  if (trust === null || trust === undefined) return "solo";
  if (trust >= s.parallel_min && hasVerificationLever(gov)) return "parallel";
  return trust >= s.solo_min ? "solo" : "restricted";
}

/** Two globs can match a common path: one literal prefix extends the other. */
const globsOverlap = (a, b) => {
  const pa = literalPrefix(String(a));
  const pb = literalPrefix(String(b));
  return pa.startsWith(pb) || pb.startsWith(pa);
};

/** Components (in components.json order) whose paths share a literal prefix with any glob of `scope`; (unmapped) if none. */
export function componentsOfScope(components, scope) {
  const hit = components.filter((c) => [c.paths ?? []].flat().some((p) => scope.some((g) => globsOverlap(p, g)))).map((c) => c.id);
  return hit.length ? hit : [UNMAPPED];
}

/**
 * Revert commits ("Revert \"…\"" or "This reverts commit …") with the change requests they cite (trailer of the revert
 * or of the reverted commit) and the files they touch. options.since: epoch ms (committer date).
 */
export function revertCommits(root, gov, { since = 0 } = {}) {
  if (!isGitRepo(root)) return [];
  const period = since ? [`--since=${new Date(since).toISOString()}`] : [];
  const log = git(root, ["-c", "core.quotePath=false", "log", "--no-merges", "--no-renames", "--name-only", "--format=%x01%H%x02%B%x03", ...period], { allowFail: true }) ?? "";
  const trailer = new RegExp(`^\\s*${gov.change_control?.cr_trailer ?? "Change-Request"}\\s*:\\s*(CR-\\d{4})`, "gim");
  const out = [];
  for (const chunk of log.split("\x01").filter(Boolean)) {
    const [sha = "", rest = ""] = chunk.split("\x02");
    const [message = "", names = ""] = rest.split("\x03");
    const reverted = /This reverts commit ([0-9a-f]{7,40})/.exec(message)?.[1];
    if (!reverted && !/^Revert "/.test(message)) continue;
    const original = reverted ? (git(root, ["log", "-1", "--format=%B", reverted], { allowFail: true }) ?? "") : "";
    const crs = [...new Set([...`${message}\n${original}`.matchAll(trailer)].map((m) => m[1]))];
    out.push({ sha: sha.trim(), crs, files: names.split("\n").map((l) => l.trim()).filter(Boolean) });
  }
  return out;
}

const flat = (v) => [v ?? []].flat().filter(Boolean).map(String);

/** Why an implemented change request is not clean ([] when it is). */
function reasonsOf(cr, { acked, reverted, ciFailed, requireEvidence }) {
  const m = cr.meta;
  const reasons = [];
  for (const id of flat(m.criteria_waived)) reasons.push(`waived ${id}`);
  if (acked.has(cr.id)) reasons.push("its acceptance needed --ack");
  const sha = reverted.get(cr.id);
  if (sha) reasons.push(`reverted (commit ${sha.slice(0, 7)})`);
  // Any failed run counts, also when a later one passed: trust measures first-time-right, not eventual success.
  const failed = ciFailed.get(cr.id) ?? 0;
  if (failed) reasons.push(`CI failed (${failed} run${failed === 1 ? "" : "s"})`);
  if (requireEvidence) {
    // A replay entry is evidence even without its criteria_evidence line (CI replays it with the base control CLI).
    const proved = new Set([...flat(m.criteria_evidence), ...flat(m.criteria_replay)].map((e) => /^\s*(AC-\d+)\s*=/i.exec(e)?.[1]?.toUpperCase()).filter(Boolean));
    for (const id of flat(m.criteria_met)) if (!proved.has(id.toUpperCase())) reasons.push(`${id} met without evidence (verification.require_evidence)`);
  }
  return reasons;
}

/**
 * Why each implemented change request is not clean, from repository data only: returns cr => reasons ([] when
 * clean). The one definition of "clean on the first try" for trust and agd metrics.
 */
export function cleanReasons(root, gov) {
  const acked = new Set((loadBaseline(root).history ?? []).filter((h) => flat(h.acknowledged).length).map((h) => h.change));
  const reverted = new Map();
  for (const r of revertCommits(root, gov)) for (const id of r.crs) if (!reverted.has(id)) reverted.set(id, r.sha);
  const ciFailed = failedRunsByChange(root);
  const requireEvidence = gov.verification?.require_evidence === true;
  return (cr) => reasonsOf(cr, { acked, reverted, ciFailed, requireEvidence });
}

/**
 * Trust per component, from repository data only. options.now: epoch ms (the end of the window; default now).
 * Returns { settings, lever, components: [{ component, trust, clean, total, level, restricted_by_governance, evidence }] }.
 * evidence: the change requests counted, newest first, each { cr, status, closed_at, clean, reasons }.
 */
export function trustReport(root, gov, { now = Date.now(), components: given } = {}) {
  const settings = trustSettings(gov);
  const components = (given ?? loadComponents(root, gov).components).filter((c) => c?.id);
  // Only implemented change requests: rejecting or withdrawing a proposal is a design decision, not an implementation outcome.
  const archived = listChanges(root, gov).filter((c) => c.state === "archived" && c.meta.status === "implemented");
  const reasonsFor = cleanReasons(root, gov);
  const closedAt = (cr) => Date.parse(cr.meta.closed_at ?? "") || 0;
  const byComponent = new Map([...components.map((c) => c.id), UNMAPPED].map((id) => [id, []]));
  for (const cr of archived) for (const id of componentsOfScope(components, changeScope(cr.meta))) byComponent.get(id).push(cr);
  const from = now - settings.window_days * DAY;
  const restricted = new Set(flat(gov.restricted_components));
  const rows = [];
  for (const [component, crs] of byComponent) {
    const sorted = [...crs].sort((a, b) => closedAt(b) - closedAt(a) || (a.id < b.id ? 1 : -1));
    const inWindow = sorted.filter((c) => closedAt(c) >= from && closedAt(c) <= now);
    // The window, reaching back to the last min_crs change requests when it holds fewer.
    const sample = inWindow.length >= settings.min_crs ? inWindow : sorted.filter((c) => closedAt(c) <= now).slice(0, settings.min_crs);
    const evidence = sample.map((cr) => {
      const reasons = reasonsFor(cr);
      return { cr: cr.id, status: cr.meta.status ?? null, closed_at: cr.meta.closed_at ?? null, clean: !reasons.length, reasons };
    });
    const clean = evidence.filter((e) => e.clean).length;
    const total = evidence.length;
    const trust = total >= settings.min_crs ? Math.round((clean / total) * 1e4) / 1e4 : null;
    rows.push({ component, trust, clean, total, level: componentLevel(gov, trust), restricted_by_governance: restricted.has(component), evidence });
  }
  return { settings, lever: hasVerificationLever(gov), components: rows };
}

/** "0.67" or "unknown". */
export const formatTrust = (trust) => (trust === null || trust === undefined ? "unknown" : trust.toFixed(2));

/** "restricted (trust 0.25, 1 of 4 change requests clean)" or "solo (trust unknown: 2 implemented change requests, fewer than trust.min_crs 3)". */
export function describeTrust(row, settings) {
  if (row.trust === null) return `${row.level} (trust unknown: ${row.total} implemented change request${row.total === 1 ? "" : "s"}, fewer than trust.min_crs ${settings.min_crs})`;
  return `${row.level} (trust ${formatTrust(row.trust)}, ${row.clean} of ${row.total} change requests clean)`;
}

/**
 * Trust of the components a change request (id or object) reaches. Returns { cr, settings, components, parallel, blocking }:
 * `blocking` is the first reached component below parallel (the lowest level first), or null.
 */
export function changeTrust(root, gov, change, options = {}) {
  const cr = typeof change === "string" ? findChange(root, gov, change) : change;
  const components = loadComponents(root, gov).components.filter((c) => c?.id);
  const report = trustReport(root, gov, { ...options, components });
  const reached = componentsOfScope(components, changeScope(cr.meta));
  const rows = report.components.filter((r) => reached.includes(r.component));
  const rank = (r) => LEVELS.indexOf(r.level);
  const blocking = rows.filter((r) => r.level !== "parallel").sort((a, b) => rank(b) - rank(a))[0] ?? null;
  return { cr: cr.id, settings: report.settings, lever: report.lever, components: rows, parallel: !blocking, blocking };
}
