// CI results as repository data: `agd ci import` reads the JSON of `gh run list` (agd stays offline and
// dependency-free), attributes each run to a change request and merges it into .engineering/ci-results.json, a
// human-only file. The file is deterministic (sorted, stable keys), so `agd garden` and trust read the same runs
// on every clone.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { PATHS } from "./config.mjs";
import { git, isGitRepo } from "./git.mjs";
import { AgdError, writeJson } from "./util.mjs";

export const CI_RESULTS_VERSION = 1;
/** The `gh run list --json` fields agd reads. */
export const GH_FIELDS = ["databaseId", "headBranch", "headSha", "conclusion", "name", "createdAt", "event"];

const invalid = (message) => new AgdError(`CI_IMPORT_INVALID: ${message}. Expected the output of: gh run list --json ${GH_FIELDS.join(",")}`, { code: "CI_IMPORT_INVALID" });
const isText = (v) => typeof v === "string";

/** Parse and validate the JSON array of `gh run list`. Throws CI_IMPORT_INVALID. */
export function parseCiRuns(text) {
  let data;
  try {
    data = JSON.parse(String(text).replace(/^﻿/, ""));
  } catch (error) {
    throw invalid(`not JSON (${error.message})`);
  }
  if (!Array.isArray(data)) throw invalid("not a JSON array");
  return data.map((r, i) => {
    const at = `run #${i + 1}`;
    if (!r || typeof r !== "object" || Array.isArray(r)) throw invalid(`${at} is not an object`);
    if (!Number.isSafeInteger(r.databaseId) || r.databaseId <= 0) throw invalid(`${at}: databaseId must be a positive integer`);
    // The sha reaches `git log` as an argument: hex only, so it can never be read as an option.
    if (!isText(r.headSha) || !/^[0-9a-f]{7,64}$/i.test(r.headSha)) throw invalid(`${at} (${r.databaseId}): headSha must be a hexadecimal commit id`);
    for (const key of ["headBranch", "conclusion", "name", "event"]) if (r[key] !== undefined && r[key] !== null && !isText(r[key])) throw invalid(`${at} (${r.databaseId}): ${key} must be a string`);
    if (!isText(r.createdAt) || !Number.isFinite(Date.parse(r.createdAt))) throw invalid(`${at} (${r.databaseId}): createdAt must be a date`);
    return r;
  });
}

/** The current results file, or an empty one. */
export function loadCiResults(root) {
  const file = path.join(root, PATHS.ciResults);
  if (!existsSync(file)) return { version: CI_RESULTS_VERSION, runs: [] };
  let data;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new AgdError(`CI_IMPORT_INVALID: ${PATHS.ciResults} is not valid JSON (${error.message}); restore it from Git`, { code: "CI_IMPORT_INVALID" });
  }
  return { version: CI_RESULTS_VERSION, runs: Array.isArray(data?.runs) ? data.runs : [] };
}

/**
 * The default branches: main and master always, plus the branch refs/remotes/origin/HEAD points to in this clone.
 * agd has no setting for it; the same two names defaultBase (changes.mjs) looks for.
 */
export function defaultBranches(root, { gitRepo = isGitRepo(root) } = {}) {
  const names = new Set(["main", "master"]);
  const head = gitRepo ? git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], { allowFail: true }) : null;
  if (head?.startsWith("origin/")) names.add(head.slice("origin/".length));
  return names;
}

/**
 * A push run of a default branch tests that branch, not a change request: its head commit may be a merge or an
 * approval commit whose trailer names one, and a failure there must not make that change request unclean.
 */
export const isDefaultBranchPush = (run, defaults) => run.event === "push" && defaults.has(String(run.headBranch ?? ""));

/**
 * The change request of a run: the branch pattern on its branch, then the trailer of its head commit (when present
 * locally). A push run of a default branch is never attributed by trailer (options.defaults: defaultBranches()).
 */
export function attributeRun(root, gov, run, { gitRepo = isGitRepo(root), defaults = defaultBranches(root, { gitRepo }) } = {}) {
  const cc = gov.change_control ?? {};
  const byBranch = cc.branch_pattern ? new RegExp(cc.branch_pattern).exec(String(run.headBranch ?? "")) : null;
  if (byBranch?.[1]) return byBranch[1];
  if (!gitRepo || isDefaultBranchPush(run, defaults)) return null;
  const message = git(root, ["log", "-1", "--format=%B", String(run.headSha), "--"], { allowFail: true });
  if (!message) return null;
  const trailer = new RegExp(`^\\s*${cc.cr_trailer ?? "Change-Request"}\\s*:\\s*(CR-\\d{4})`, "im").exec(message);
  return trailer?.[1] ?? null;
}

/** One stored run, keys in a fixed order. */
const stored = (r, cr) => ({
  id: r.databaseId,
  cr,
  branch: r.headBranch ?? null,
  sha: r.headSha.toLowerCase(),
  conclusion: r.conclusion ? String(r.conclusion) : null,
  name: r.name ?? null,
  at: new Date(Date.parse(r.createdAt)).toISOString(),
  event: r.event ?? null,
});

/**
 * Merge `gh run list` output into .engineering/ci-results.json, deduplicated by run id and sorted by id.
 * A run already stored with a change request keeps it when this clone cannot attribute it (the commit is absent),
 * except a push run of a default branch: its attribution is recomputed on every import, so it becomes null even when
 * an older agd stored one.
 * Returns { file, imported, added, updated, unattributed, total }.
 */
export function importCiRuns(root, gov, text) {
  const runs = parseCiRuns(text);
  const current = loadCiResults(root);
  const byId = new Map(current.runs.map((r) => [r.id, r]));
  const gitRepo = isGitRepo(root);
  const defaults = defaultBranches(root, { gitRepo });
  let added = 0;
  let updated = 0;
  let unattributed = 0;
  for (const r of runs) {
    const before = byId.get(r.databaseId);
    const kept = isDefaultBranchPush(r, defaults) ? null : before?.cr;
    const next = stored(r, attributeRun(root, gov, r, { gitRepo, defaults }) ?? kept ?? null);
    if (!next.cr) unattributed++;
    if (!before) added++;
    else if (JSON.stringify(before) !== JSON.stringify(next)) updated++;
    byId.set(next.id, next);
  }
  const all = [...byId.values()].sort((a, b) => a.id - b.id);
  writeJson(path.join(root, PATHS.ciResults), { version: CI_RESULTS_VERSION, runs: all });
  return { file: PATHS.ciResults, imported: runs.length, added, updated, unattributed, total: all.length };
}

/**
 * Whether ci-results.json only grew between two contents (Buffers or strings; null = absent): the new one is
 * readable, keeps every run of the old one by id and leaves every failure as it was (conclusion and change request).
 * An import does exactly that; the guard keeps the file after an agent close only then, so an agent cannot erase
 * its own failures.
 */
export function ciResultsOnlyGrew(before, after) {
  const runs = (content) => {
    const data = JSON.parse(String(content).replace(/^﻿/, ""));
    if (!Array.isArray(data?.runs)) throw new Error("no runs");
    return new Map(data.runs.map((r) => [r?.id, r]));
  };
  if (after === null || after === undefined) return false;
  try {
    const next = runs(after);
    if (before === null || before === undefined) return true;
    for (const [id, old] of runs(before)) {
      const now = next.get(id);
      if (!now) return false;
      if (old?.conclusion === "failure" && (now.conclusion !== "failure" || now.cr !== old.cr)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Failed runs (conclusion "failure"; not cancelled, skipped or still running) attributed to a change request. */
export function failedCiRuns(root, { since = 0 } = {}) {
  let runs;
  try {
    runs = loadCiResults(root).runs;
  } catch {
    return []; // an unreadable file fails "agd ci import" loudly; readers count what they can read
  }
  return runs.filter((r) => r.conclusion === "failure" && r.cr && (!since || Date.parse(r.at) >= since));
}

/** Map change request -> number of failed runs. */
export function failedRunsByChange(root) {
  const counts = new Map();
  for (const r of failedCiRuns(root)) counts.set(r.cr, (counts.get(r.cr) ?? 0) + 1);
  return counts;
}
