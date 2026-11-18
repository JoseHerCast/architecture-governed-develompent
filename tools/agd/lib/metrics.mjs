// Per change request metrics, written at close: changes/archived/<CR>/metrics.json.
//
// The guard stamps every line of .engineering/local/{usage,routing,governance}.jsonl with the branch and the change
// request it names (see attribution() in usage.mjs). At close, this machine's lines for the change request become
// repository data: tokens and cost by model, mistakes by gardener signal, replays, timings and CI runs. Lines
// written before the attribution existed carry no `cr` and are not counted. What was not measured is null, never 0.
//
// Before writing, the close imports the change request's CI runs with `gh run list` when gh is installed and
// authenticated (ci.import_at_close); otherwise it says CI_IMPORT_SKIPPED and gives the manual command.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { PATHS, loadBaseline } from "./config.mjs";
import { changeCriteria } from "./changes.mjs";
import { GH_FIELDS, importCiRuns, loadCiResults } from "./ci.mjs";
import { SIGNALS } from "./garden.mjs";
import { git, headBranch, isGitRepo } from "./git.mjs";
import { revertCommits } from "./trust.mjs";
import { crOfBranch } from "./usage.mjs";
import { writeJson } from "./util.mjs";

export const METRICS_VERSION = 1;
export const METRICS_FILE = "metrics.json";
export const GH_TIMEOUT_MS = 20000;
export const GH_RUN_LIMIT = 100;

const DAY = 86400e3;
const TOKEN_FIELDS = ["input", "output", "reasoning", "cache_read", "cache_write"];

function readJsonl(root, rel) {
  const file = path.join(root, rel);
  if (!existsSync(file)) return [];
  const out = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && typeof e === "object") out.push(e);
    } catch {
      // a truncated line (the host stopped mid-write) is skipped
    }
  }
  return out;
}

/** This machine's local log lines attributed to change request `id`. */
function localLines(root, id) {
  const of = (rel) => readJsonl(root, rel).filter((e) => e.cr === id);
  return { usage: of(PATHS.usageLog).filter((e) => e.event === "usage"), routing: of(PATHS.routingLog), governance: of(PATHS.governanceLog) };
}

const round = (n, digits) => Math.round(n * 10 ** digits) / 10 ** digits;
const daysBetween = (from, to) => {
  const a = Date.parse(from ?? "");
  const b = Date.parse(to ?? "");
  return Number.isFinite(a) && Number.isFinite(b) ? round((b - a) / DAY, 2) : null;
};
const text = (v) => (v === undefined || v === null || v === "" ? null : String(v));
const list = (v) => [v ?? []].flat().filter(Boolean);

function tokenTotals(lines) {
  const t = Object.fromEntries(TOKEN_FIELDS.map((f) => [f, 0]));
  for (const e of lines) for (const f of TOKEN_FIELDS) t[f] += Number(e[f]) || 0;
  return t;
}
const costOf = (lines) => round(lines.reduce((n, e) => n + (Number(e.cost) || 0), 0), 6);

/** CI runs stored for `id` in ci-results.json; null when nothing was imported for it and the close import was skipped. */
function ciCounts(root, id, ci) {
  let runs = [];
  try {
    runs = loadCiResults(root).runs.filter((r) => r.cr === id);
  } catch {
    return { runs: null, failed: null };
  }
  if (!runs.length && !ci?.imported) return { runs: null, failed: null };
  return { runs: runs.length, failed: runs.filter((r) => r.conclusion === "failure").length };
}

function mistakes(root, gov, cr, local, ci) {
  const id = cr.id;
  const measured = local.usage.length + local.routing.length + local.governance.length > 0;
  const history = (loadBaseline(root).history ?? []).filter((h) => h.change === id);
  const counts = {
    denied: local.governance.filter((e) => e.event === "denied").length,
    restored: local.governance
      .filter((e) => e.event === "shell.protected_change" && !e.kept_committed && !e.kept_human_command)
      .reduce((n, e) => n + list(e.restored).length + list(e.removed).length + list(e.unrestorable).length, 0),
    outside: local.governance.filter((e) => e.event === "preflight.outside_paths" && e.file).length,
    routing: local.routing.filter((e) => e.event === "model.request" && (e.status === "violation" || e.blocked)).length,
  };
  const repository = {
    ack: history.filter((h) => list(h.acknowledged).length).length,
    waived: list(cr.meta.criteria_waived).length,
    dropped: cr.meta.status === "rejected" || cr.meta.status === "withdrawn" ? 1 : 0,
    except: history.reduce((n, h) => n + list(h.rules?.except_added).length, 0),
    revert: isGitRepo(root) ? revertCommits(root, gov).filter((r) => r.crs.includes(id)).length : null,
    // Suppressions are found in the Git history of the whole project; one change request's share is not known at close.
    suppression: null,
    ci_failed: ci.failed,
  };
  return Object.fromEntries(SIGNALS.map((s) => [s.key, s.source === "local" ? (measured ? counts[s.key] : null) : repository[s.key]]));
}

/**
 * The metrics of a closed change request (`cr` as findChange/closeChange return it). options.ci: the result of
 * importCiAtClose (or { skipped }). Keys in a fixed order; maps sorted by key.
 */
export function changeMetrics(root, gov, cr, { ci = { skipped: "not attempted" } } = {}) {
  const m = cr.meta;
  const created = text(m.created_at) ?? text(m.created); // CRs created before created_at existed have the date only
  const local = localLines(root, cr.id);
  const ciRuns = ciCounts(root, cr.id, ci);
  const usage = local.usage;
  const byModel = new Map();
  for (const e of usage) {
    const key = text(e.model) ?? "(unknown)";
    byModel.set(key, [...(byModel.get(key) ?? []), e]);
  }
  return {
    version: METRICS_VERSION,
    cr: cr.id,
    closed_by: text(m.closed_by),
    timings: {
      created,
      design_opened: text(m.design_opened_at),
      approved: text(m.approved_at),
      closed: text(m.closed_at),
      days_to_approve: daysBetween(created, m.approved_at),
      days_approve_to_close: daysBetween(m.approved_at, m.closed_at),
      days_total: daysBetween(created, m.closed_at),
    },
    sessions: usage.length ? new Set(usage.map((e) => e.session).filter(Boolean)).size : null,
    tokens: usage.length ? tokenTotals(usage) : null,
    cost_usd: usage.length ? costOf(usage) : null,
    by_model: usage.length
      ? Object.fromEntries(
          [...byModel.keys()].sort().map((key) => [key, { ...tokenTotals(byModel.get(key)), cost_usd: costOf(byModel.get(key)) }]),
        )
      : null,
    mistakes: mistakes(root, gov, cr, local, ciRuns),
    replays: { criteria: changeCriteria(cr).criteria.length, run: list(m.criteria_replay).length },
    ci: ciRuns,
  };
}

/** Write changes/archived/<CR>/metrics.json. Returns { file (repository-relative), metrics }. */
export function writeChangeMetrics(root, gov, cr, options = {}) {
  const metrics = changeMetrics(root, gov, cr, options);
  writeJson(path.join(cr.dir, METRICS_FILE), metrics);
  return { file: `${cr.relDir}/${METRICS_FILE}`, metrics };
}

/**
 * The branch the change request was worked on: the checked-out one when it names the CR, else the latest branch
 * that names it in this machine's logs. null when none does (gh would list another branch's runs).
 */
export function changeBranch(root, gov, id) {
  const current = headBranch(root);
  if (crOfBranch(gov, current) === id) return current;
  const logged = [PATHS.usageLog, PATHS.routingLog, PATHS.governanceLog]
    .flatMap((rel) => readJsonl(root, rel))
    .filter((e) => e.cr === id && crOfBranch(gov, e.branch) === id)
    .sort((a, b) => String(a.ts ?? "").localeCompare(String(b.ts ?? "")));
  return logged.at(-1)?.branch ?? null;
}

/** gh without a shell, bounded in time. */
export function runGh(args, { cwd, timeout }) {
  return spawnSync("gh", args, { cwd, timeout, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
}

const ghArgs = (branch) => ["run", "list", "--branch", branch, "--json", GH_FIELDS.join(","), "--limit", String(GH_RUN_LIMIT)];
const manualCommand = (branch) => `gh ${ghArgs(branch ?? "<branch>").join(" ")} > runs.json && agd ci import --file runs.json`;

/** True when an executable named `name` is on PATH (PATHEXT on Windows). Reads the file system; runs nothing. */
export function onPath(name, env = process.env) {
  const dirs = String(env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? ["", ...String(env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)] : [""];
  return dirs.some((dir) => exts.some((ext) => existsSync(path.join(dir, `${name}${ext}`))));
}

/**
 * Import the change request's CI runs into .engineering/ci-results.json at close. Never throws: returns
 * { imported, branch, command } or { code: "CI_IMPORT_SKIPPED", skipped: reason, branch, command }. options.run: the gh
 * runner, options.ghOnPath: whether gh is installed when gh is not run (tests inject both).
 */
export function importCiAtClose(root, gov, cr, { run = runGh, timeoutMs = GH_TIMEOUT_MS, ghOnPath = () => onPath("gh") } = {}) {
  const branch = changeBranch(root, gov, cr.id);
  const command = manualCommand(branch);
  const skip = (reason) => ({ code: "CI_IMPORT_SKIPPED", skipped: reason, branch, command });
  if (gov.ci?.import_at_close === false) return skip("ci.import_at_close is false");
  if (!branch) return skip(`no branch names ${cr.id} (change_control.branch_pattern) in this clone`);
  if (!isGitRepo(root) || !git(root, ["remote"], { allowFail: true })) {
    // gh is not run without a remote: say whether it is missing too, so the human fixes both at once.
    return skip(`this clone has no Git remote for gh to read${ghOnPath() ? "" : " and gh is not installed (not on PATH)"}`);
  }
  let r;
  try {
    r = run(ghArgs(branch), { cwd: root, timeout: timeoutMs });
  } catch (error) {
    r = { error };
  }
  if (r?.error?.code === "ENOENT") return skip("gh is not installed (not on PATH)");
  if (r?.error?.code === "ETIMEDOUT" || r?.signal) return skip(`gh did not answer within ${Math.round(timeoutMs / 1000)} s (offline?)`);
  if (r?.error) return skip(`gh could not run: ${r.error.message}`);
  if (r?.status !== 0) {
    const first = String(r?.stderr ?? "").trim().split(/\r?\n/).find(Boolean) ?? "";
    return skip(`gh failed (exit ${r?.status})${first ? `: ${first.trim()}` : ""}`);
  }
  try {
    return { imported: importCiRuns(root, gov, r.stdout), branch, command };
  } catch (error) {
    return skip(`gh output not imported: ${error.message}`);
  }
}

/** What the close commit stages: the changes folder, plus the CI results when the close imported runs. */
export function closeCommitPaths(root, cr, ci) {
  const paths = [cr.relDir.split("/")[0]];
  if (ci?.imported && existsSync(path.join(root, PATHS.ciResults))) paths.push(PATHS.ciResults);
  return paths;
}
