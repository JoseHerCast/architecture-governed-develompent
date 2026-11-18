// The pre-agd baseline: what the team's Git history looked like before agd was installed, so the pilot can compare
// "before agd" with "now" on the same measures. Deterministic from Git alone: the same history gives the same bytes.
//
// "Before agd" ends at the last commit before the one that added .engineering/governance.json (the adoption commit);
// while that file is not committed yet (right after `agd init`), at HEAD. The window is the N days (default 90)
// that end at that commit's date. Measures: commits per week, share of revert commits, share of fix commits and
// the median number of files changed per commit (merges excluded).
//
// Stored once in .engineering/baseline-metrics.json (human-only like the rest of .engineering/): `agd init` and
// `agd upgrade` write it when it is absent; `agd metrics --baseline` (human) writes it, or recomputes it with --force.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { PATHS } from "./config.mjs";
import { git, isGitRepo } from "./git.mjs";
import { writeJson } from "./util.mjs";

export const BASELINE_WINDOW_DAYS = 90;
const DAY = 86400e3;

const round = (n, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;

function median(values) {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : round((v[m - 1] + v[m]) / 2);
}

/** A revert: Git's own `Revert "…"` subject or "This reverts commit" body, or a conventional `revert:`. */
export const isRevert = (message) => /^Revert "/.test(message) || /This reverts commit [0-9a-f]{7,40}/.test(message) || /^revert(\([^)]*\))?!?:/i.test(message);
/** A fix: conventional `fix:` / `fix(scope):`, or a subject that starts with fix, fixes, fixed or hotfix. */
export const isFix = (message) => /^(?:hot)?fix(?:e[sd])?\b/i.test(message);

/** The commit that added .engineering/governance.json (the oldest one, if it was added more than once), or null. */
export function adoptionCommit(root) {
  const out = git(root, ["log", "--diff-filter=A", "--format=%H", "--", PATHS.governance], { allowFail: true }) ?? "";
  const shas = out.split("\n").map((l) => l.trim()).filter(Boolean);
  return shas.length ? shas[shas.length - 1] : null;
}

const commitDate = (root, rev) => git(root, ["log", "-1", "--format=%cI", rev], { allowFail: true }) || null;

/**
 * Commits reachable from `tip` whose committer date is in [from, to] (epoch ms), merges excluded:
 * [{ sha, at, revert, fix, files }], newest first.
 */
export function historyCommits(root, tip, from, to) {
  if (!tip) return [];
  const args = ["-c", "core.quotePath=false", "log", "--no-merges", "--no-renames", "--numstat", "--format=%x1e%H%x1f%cI%x1f%B%x1d", `--since=${new Date(from).toISOString()}`, `--until=${new Date(to).toISOString()}`, tip];
  const out = git(root, args, { allowFail: true }) ?? "";
  const commits = [];
  for (const record of out.split("\x1e").filter((r) => r.trim())) {
    const [sha = "", at = "", rest = ""] = record.split("\x1f");
    const [message = "", stat = ""] = rest.split("\x1d");
    const time = Date.parse(at);
    if (!(time >= from && time <= to)) continue; // --since/--until are a traversal hint; the dates decide
    const text = message.trim();
    commits.push({ sha: sha.trim(), at, revert: isRevert(text), fix: isFix(text), files: stat.split("\n").filter((l) => l.trim()).length });
  }
  return commits;
}

/** The measures of a list of commits over a span of days. */
export function measures(commits, days) {
  const n = commits.length;
  const weeks = Math.max(days, 1) / 7;
  return {
    commits: n,
    weeks: round(weeks),
    commits_per_week: round(n / weeks),
    revert_share: n ? round(commits.filter((c) => c.revert).length / n, 4) : null,
    fix_share: n ? round(commits.filter((c) => c.fix).length / n, 4) : null,
    files_changed_median: median(commits.map((c) => c.files)),
  };
}

/** Days from `from` (or the repository's first commit, if later) to `to`: a young repository is not diluted. */
function spanDays(root, tip, from, to) {
  const roots = (git(root, ["rev-list", "--max-parents=0", tip], { allowFail: true }) ?? "").split("\n").filter(Boolean);
  const first = Math.min(...roots.map((r) => Date.parse(commitDate(root, r) ?? "")).filter(Number.isFinite), to);
  return (to - Math.max(from, first)) / DAY;
}

/**
 * Measures of the commits reachable from HEAD in [from, to]: "now", for the comparison in agd metrics. A period that
 * starts before the adoption commit starts at its date instead (clipped_to_adoption), so no pre-agd commit counts
 * as "now". `from` is the start actually measured.
 */
export function currentMeasures(root, from, to) {
  if (!isGitRepo(root)) return null;
  const head = git(root, ["rev-parse", "--verify", "-q", "HEAD"], { allowFail: true });
  if (!head) return null;
  const adoption = adoptionCommit(root);
  const adoptedAt = adoption ? Date.parse(commitDate(root, adoption) ?? "") : NaN;
  const clipped = Number.isFinite(adoptedAt) && adoptedAt > from && adoptedAt <= to;
  const start = clipped ? adoptedAt : from;
  return { from: new Date(start).toISOString(), clipped_to_adoption: clipped, ...measures(historyCommits(root, head, start, to), spanDays(root, head, start, to)) };
}

/**
 * The baseline, computed from Git (null when the directory is not a Git repository). The last commit before agd is
 * the parent of the adoption commit (none when agd was there from the first commit), or HEAD before the adoption.
 */
export function computeBaseline(root, { windowDays = BASELINE_WINDOW_DAYS } = {}) {
  if (!isGitRepo(root)) return null;
  const adoption = adoptionCommit(root);
  const tip = adoption
    ? git(root, ["rev-parse", "--verify", "-q", `${adoption}^`], { allowFail: true }) || null
    : git(root, ["rev-parse", "--verify", "-q", "HEAD"], { allowFail: true }) || null;
  const base = { version: 1, source: "Git history before agd was installed", adoption_commit: adoption, last_commit_before_agd: tip, window_days: windowDays };
  if (!tip) return { ...base, from: null, to: null, ...measures([], windowDays), note: "no Git history before agd" };
  const to = Date.parse(commitDate(root, tip));
  const from = to - windowDays * DAY;
  return { ...base, from: new Date(from).toISOString(), to: new Date(to).toISOString(), ...measures(historyCommits(root, tip, from, to), spanDays(root, tip, from, to)) };
}

export function readBaselineMetrics(root) {
  const file = path.join(root, PATHS.baselineMetrics);
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

/**
 * Write the baseline when it is absent (or always, with force). Returns { file, written, baseline }: written false
 * when a baseline already existed (it is the reference the pilot is judged against: never silently replaced) or
 * when there is no Git repository yet (baseline null).
 */
export function writeBaselineMetrics(root, { force = false, windowDays } = {}) {
  const file = PATHS.baselineMetrics;
  const existing = readBaselineMetrics(root);
  if (existing && !force) return { file, written: false, baseline: existing };
  const baseline = computeBaseline(root, windowDays ? { windowDays } : {});
  if (!baseline) return { file, written: false, baseline: null };
  writeJson(path.join(root, file), baseline);
  return { file, written: true, baseline };
}
