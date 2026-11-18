// Per-CR metrics at close: the guard's log lines carry the branch and the change request resolved from it, and
// "agd change close" writes changes/archived/<CR>/metrics.json from this machine's local logs (tokens, cost by
// model, mistakes by signal, timings), importing the CR's CI runs first when gh is available.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_GOVERNANCE, PATHS, loadGovernance } from "../../tools/agd/lib/config.mjs";
import { approveChange, closeChange, createChange, findChange, openDesignWindow } from "../../tools/agd/lib/changes.mjs";
import { GH_FIELDS, ciResultsOnlyGrew, loadCiResults } from "../../tools/agd/lib/ci.mjs";
import { SIGNALS } from "../../tools/agd/lib/garden.mjs";
import { headBranch } from "../../tools/agd/lib/git.mjs";
import { METRICS_FILE, changeMetrics, closeCommitPaths, importCiAtClose, writeChangeMetrics } from "../../tools/agd/lib/metrics.mjs";
import { evaluateShell } from "../../tools/agd/lib/policy.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { attribution, attributionCache, crOfBranch, usageEntry } from "../../tools/agd/lib/usage.mjs";
import { readJsonc, writeJson } from "../../tools/agd/lib/util.mjs";

const CLI = path.resolve("tools/agd/agd.mjs");
const DAY = 86400e3;
const BRANCH = "feat/CR-0002-enrich";

const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (root, rel, text) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const jsonl = (root, rel, entries) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  for (const e of entries) appendFileSync(path.join(root, rel), `${JSON.stringify(e)}\n`);
};
function setGovernance(root, patch) {
  const file = path.join(root, PATHS.governance);
  const gov = readJsonc(file);
  for (const [k, v] of Object.entries(patch)) gov[k] = { ...(gov[k] ?? {}), ...v };
  writeJson(file, gov);
  return loadGovernance(root);
}

/** Baseline accepted; CR-0002 (patch, AC-1/AC-2) approved through a design window; CR-0003 (patch, no criteria). On BRANCH. */
function project({ remote = true } = {}) {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-metrics-")), "repo");
  initProject(root, { name: "metrics", owners: ["@owner"] });
  git(root, "init", "-q", "-b", BRANCH);
  git(root, "config", "user.name", "Tester");
  git(root, "config", "user.email", "t@example.com");
  if (remote) git(root, "remote", "add", "origin", "https://github.com/acme/app.git");
  let gov = loadGovernance(root);
  const base = createChange(root, gov, { title: "Initial baseline", type: "structural", scope: ["src/**"], introduces: ["FR-1"], acceptance: [{ ids: ["FR-1"], text: "Analysts can triage an alert." }] });
  write(root, "docs/design/prd/prd.md", "## Requirements\n\n#### FR-1: Triage alerts\n\nAnalysts triage alerts.\n");
  approveChange(root, gov, base.id, { by: "Owner" });
  const cr = createChange(root, gov, {
    title: "Enrich alerts",
    type: "patch",
    scope: ["src/triage/**"],
    acceptance: [
      { ids: ["FR-1"], text: "An enriched alert shows its source." },
      { ids: ["FR-1"], text: "Triage still works." },
    ],
  });
  openDesignWindow(root, gov, cr.id, { by: "Owner" });
  approveChange(root, gov, cr.id, { by: "Owner" });
  const patch = createChange(root, gov, { title: "Fix typo", type: "patch", scope: ["src/triage/**"] });
  approveChange(root, gov, patch.id, { by: "Owner" });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  gov = loadGovernance(root);
  return { root, gov, cr, patch };
}

const usage = (cr, session, model, [input, output, reasoning, cacheRead, cacheWrite], cost) => ({
  ts: "2026-11-10T10:00:00.000Z",
  event: "usage",
  session,
  message: "m",
  branch: cr ? BRANCH : "main",
  cr,
  agent: "gentle-ai-worker",
  role: "implementation",
  model,
  finish: "stop",
  input,
  output,
  reasoning,
  cache_read: cacheRead,
  cache_write: cacheWrite,
  cost,
});

function syntheticLogs(root) {
  const { usageLog, governanceLog, routingLog } = PATHS;
  jsonl(root, usageLog, [
    usage("CR-0002", "s1", "anthropic/opus", [1000, 200, 50, 4000, 10], 0.5),
    usage("CR-0002", "s2", "opencode-go/kimi", [300, 100, 0, 0, 0], 0.1),
    usage("CR-0002", "s1", "anthropic/opus", [100, 0, 0, 0, 0], 0.25),
    usage("CR-0009", "s3", "anthropic/opus", [9999, 9999, 0, 0, 0], 9),
    { ...usage(null, "s4", "anthropic/opus", [5, 5, 0, 0, 0], 1), cr: undefined, branch: undefined }, // an old line: no cr
  ]);
  jsonl(root, governanceLog, [
    { ts: "2026-11-10T10:00:00Z", branch: BRANCH, cr: "CR-0002", event: "denied", code: "AGD_SHELL_PROTECTED", action: "bash", resources: ["x"] },
    { ts: "2026-11-10T10:01:00Z", branch: BRANCH, cr: "CR-0002", event: "denied", code: "AGD_ARCHITECTURE_VIOLATION", file: "src/a.ts" },
    { ts: "2026-11-10T10:02:00Z", branch: BRANCH, cr: "CR-0002", event: "shell.protected_change", restored: ["docs/a.md"], removed: ["docs/b.md"], unrestorable: [] },
    { ts: "2026-11-10T10:03:00Z", branch: BRANCH, cr: "CR-0002", event: "shell.protected_change", restored: ["docs/c.md"], kept_committed: true },
    { ts: "2026-11-10T10:04:00Z", branch: BRANCH, cr: "CR-0002", event: "preflight.outside_paths", file: "src/z.ts" },
    { ts: "2026-11-10T10:05:00Z", branch: "main", cr: "CR-0009", event: "denied", code: "AGD_SHELL_PROTECTED" },
    { ts: "2026-11-10T10:06:00Z", event: "denied", code: "AGD_SHELL_PROTECTED" },
  ]);
  jsonl(root, routingLog, [
    { ts: "2026-11-10T10:00:00Z", branch: BRANCH, cr: "CR-0002", event: "model.request", status: "violation", blocked: false },
    { ts: "2026-11-10T10:00:01Z", branch: BRANCH, cr: "CR-0002", event: "model.request", status: "compliant", blocked: false },
  ]);
}

const days = (from, to) => (from && to ? Math.round(((Date.parse(to) - Date.parse(from)) / DAY) * 100) / 100 : null);

// --- Attribution of log lines ----------------------------------------------------------------------------------

test("attribution: the CR comes from the branch pattern; the active change is the fallback; none is null", () => {
  assert.equal(crOfBranch(DEFAULT_GOVERNANCE, "feat/CR-0007-login"), "CR-0007");
  assert.equal(crOfBranch(DEFAULT_GOVERNANCE, "CR-0012"), "CR-0012");
  assert.equal(crOfBranch(DEFAULT_GOVERNANCE, "main"), null);
  assert.equal(crOfBranch(DEFAULT_GOVERNANCE, null), null);
  assert.equal(crOfBranch({ change_control: { branch_pattern: "(" } }, "CR-0001"), null, "an invalid pattern never throws");

  const root = mkdtempSync(path.join(os.tmpdir(), "agd-attr-"));
  assert.deepEqual(attribution(root, DEFAULT_GOVERNANCE), { branch: null, cr: null });
  write(root, ".git/HEAD", "ref: refs/heads/feat/CR-0004-x\n");
  assert.equal(headBranch(root), "feat/CR-0004-x");
  assert.deepEqual(attribution(path.join(root, "sub"), DEFAULT_GOVERNANCE), { branch: "feat/CR-0004-x", cr: "CR-0004" }, "found from a subfolder");
  write(root, ".git/HEAD", "ref: refs/heads/main\n");
  writeJson(path.join(root, PATHS.activeChange), { id: "CR-0006" });
  assert.deepEqual(attribution(root, DEFAULT_GOVERNANCE), { branch: "main", cr: "CR-0006" }, "the started change when the branch names none");
  write(root, ".git/HEAD", "0123456789abcdef0123456789abcdef01234567\n");
  assert.equal(headBranch(root), null, "detached HEAD has no branch");

  // A worktree: .git is a file pointing to its own git dir.
  const wt = mkdtempSync(path.join(os.tmpdir(), "agd-wt-"));
  write(wt, "gitdir/HEAD", "ref: refs/heads/CR-0008-wt\n");
  write(wt, "tree/.git", `gitdir: ${path.join(wt, "gitdir")}\n`);
  assert.equal(headBranch(path.join(wt, "tree")), "CR-0008-wt");
});

test("attribution cache: read once per TTL, refreshed after it", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "agd-attr-"));
  write(root, ".git/HEAD", "ref: refs/heads/CR-0001-a\n");
  let now = 1000;
  const attr = attributionCache(root, () => DEFAULT_GOVERNANCE, { ttlMs: 5000, now: () => now });
  assert.equal(attr().cr, "CR-0001");
  write(root, ".git/HEAD", "ref: refs/heads/CR-0002-b\n");
  now += 4000;
  assert.equal(attr().cr, "CR-0001", "cached within the TTL");
  now += 2000;
  assert.equal(attr().cr, "CR-0002", "refreshed after it");
});

test("usageEntry carries branch and cr; without an attribution both are null", () => {
  const data = { sessionID: "s1", assistantMessageID: "m", finish: "stop", cost: 0.1, tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 0 } } };
  const e = usageEntry(data, { agent: "a", role: "r", model: "p/m" }, "2026-11-10T00:00:00Z", { branch: BRANCH, cr: "CR-0002" });
  assert.equal(e.branch, BRANCH);
  assert.equal(e.cr, "CR-0002");
  const bare = usageEntry(data);
  assert.equal(bare.branch, null);
  assert.equal(bare.cr, null);
});

// --- metrics.json ---------------------------------------------------------------------------------------------

test("metrics: tokens, cost by model, mistakes by signal, replays and timings come from this machine's logs", () => {
  const { root, gov, cr } = project();
  syntheticLogs(root);
  const closed = closeChange(root, gov, cr.id, { by: "Owner", met: ["AC-1"], waived: ["AC-2"], reasons: ["AC-2=no environment"] });
  const m = changeMetrics(root, gov, closed, { ci: { skipped: "gh is not installed" } });
  assert.deepEqual(Object.keys(m), ["version", "cr", "closed_by", "timings", "sessions", "tokens", "cost_usd", "by_model", "mistakes", "replays", "ci"]);
  assert.equal(m.version, 1);
  assert.equal(m.cr, "CR-0002");
  assert.equal(m.closed_by, "Owner");
  const meta = closed.meta;
  assert.ok(meta.design_opened_at, "approval records when the design window opened");
  assert.match(meta.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, "change new records the creation time, not only the date");
  assert.equal(meta.created_at.slice(0, 10), meta.created);
  assert.deepEqual(m.timings, {
    created: meta.created_at,
    design_opened: meta.design_opened_at,
    approved: meta.approved_at,
    closed: meta.closed_at,
    days_to_approve: days(meta.created_at, meta.approved_at),
    days_approve_to_close: days(meta.approved_at, meta.closed_at),
    days_total: days(meta.created_at, meta.closed_at),
  });
  assert.ok(m.timings.days_to_approve < 0.01, "created and approved in the same test: seconds, not hours since midnight UTC");
  assert.equal(m.sessions, 2);
  assert.deepEqual(m.tokens, { input: 1400, output: 300, reasoning: 50, cache_read: 4000, cache_write: 10 });
  assert.equal(m.cost_usd, 0.85);
  assert.deepEqual(m.by_model, {
    "anthropic/opus": { input: 1100, output: 200, reasoning: 50, cache_read: 4000, cache_write: 10, cost_usd: 0.75 },
    "opencode-go/kimi": { input: 300, output: 100, reasoning: 0, cache_read: 0, cache_write: 0, cost_usd: 0.1 },
  });
  assert.deepEqual(Object.keys(m.mistakes), SIGNALS.map((s) => s.key), "every signal, in the gardener's order");
  assert.deepEqual(m.mistakes, { denied: 2, restored: 2, outside: 1, routing: 1, ack: 0, waived: 1, dropped: 0, except: 0, revert: 0, suppression: null, ci_failed: null });
  assert.deepEqual(m.replays, { criteria: 2, run: 0 });
  assert.deepEqual(m.ci, { runs: null, failed: null }, "no import and no stored run: unknown, not zero");
});

test("metrics: nothing measured on this machine is null, never zero", () => {
  const { root, gov, patch } = project();
  const closed = closeChange(root, gov, patch.id, { by: "Owner" });
  const m = changeMetrics(root, gov, closed, { ci: { skipped: "off" } });
  assert.equal(m.sessions, null);
  assert.equal(m.tokens, null);
  assert.equal(m.cost_usd, null);
  assert.equal(m.by_model, null);
  for (const s of SIGNALS.filter((x) => x.source === "local")) assert.equal(m.mistakes[s.key], null, s.key);
  assert.equal(m.mistakes.waived, 0, "repository signals are still counted");
  assert.equal(m.timings.design_opened, null, "approved without a design window");
  assert.deepEqual(m.replays, { criteria: 0, run: 0 });
});

test("metrics.json: written in the archived CR folder, stable bytes, LF, the same on a second write", () => {
  const { root, gov, cr } = project();
  syntheticLogs(root);
  const closed = closeChange(root, gov, cr.id, { by: "Owner", met: ["AC-1", "AC-2"] });
  const first = writeChangeMetrics(root, gov, closed, { ci: { skipped: "x" } });
  assert.equal(first.file, `${closed.relDir}/${METRICS_FILE}`);
  const bytes = readFileSync(path.join(root, first.file), "utf8");
  writeChangeMetrics(root, gov, closed, { ci: { skipped: "x" } });
  assert.equal(readFileSync(path.join(root, first.file), "utf8"), bytes);
  assert.ok(!bytes.includes("\r") && bytes.endsWith("}\n"));
  assert.deepEqual(JSON.parse(bytes), first.metrics);
});

// --- CI import at close ---------------------------------------------------------------------------------------

const RUNS = [
  { databaseId: 11, headBranch: BRANCH, headSha: "a".repeat(40), conclusion: "failure", name: "agd", createdAt: "2026-11-10T10:00:00Z", event: "pull_request" },
  { databaseId: 12, headBranch: BRANCH, headSha: "b".repeat(40), conclusion: "success", name: "agd", createdAt: "2026-11-10T11:00:00Z", event: "pull_request" },
];

test("CI at close: gh lists the CR branch's runs (bounded, no shell), they are imported and counted", () => {
  const { root, gov, cr } = project();
  const calls = [];
  const run = (args, options) => (calls.push({ args, options }), { status: 0, stdout: JSON.stringify(RUNS), stderr: "" });
  const ci = importCiAtClose(root, gov, cr, { run });
  assert.deepEqual(calls[0].args, ["run", "list", "--branch", BRANCH, "--json", GH_FIELDS.join(","), "--limit", "100"]);
  assert.equal(calls[0].options.timeout, 20000);
  assert.equal(ci.skipped, undefined);
  assert.equal(ci.imported.added, 2);
  assert.deepEqual(loadCiResults(root).runs.map((r) => [r.id, r.cr]), [[11, "CR-0002"], [12, "CR-0002"]]);
  const closed = closeChange(root, gov, cr.id, { by: "Owner", met: ["AC-1", "AC-2"] });
  const m = changeMetrics(root, gov, closed, { ci });
  assert.deepEqual(m.ci, { runs: 2, failed: 1 });
  assert.equal(m.mistakes.ci_failed, 1);
  assert.deepEqual(closeCommitPaths(root, closed, ci), ["changes", PATHS.ciResults]);
});

test("CI at close: gh missing, unauthenticated, offline or switched off → CI_IMPORT_SKIPPED with the manual command", () => {
  const { root, gov, cr } = project();
  const skipped = (run, why, g = gov) => {
    const ci = importCiAtClose(root, g, cr, { run });
    assert.match(ci.skipped, why);
    assert.match(ci.command, new RegExp(`gh run list --branch ${BRANCH} --json ${GH_FIELDS.join(",")} --limit 100`));
    assert.match(ci.command, /agd ci import/);
    assert.ok(!existsSync(path.join(root, PATHS.ciResults)), "nothing written");
    assert.deepEqual(closeCommitPaths(root, cr, ci), ["changes"]);
  };
  skipped(() => ({ error: Object.assign(new Error("spawnSync gh ENOENT"), { code: "ENOENT" }) }), /not installed/);
  skipped(() => ({ status: 4, stdout: "", stderr: "To get started with GitHub CLI, please run:  gh auth login\n" }), /gh auth login/);
  skipped(() => ({ error: Object.assign(new Error("spawnSync gh ETIMEDOUT"), { code: "ETIMEDOUT" }), signal: "SIGTERM" }), /did not answer/);
  skipped(() => ({ status: 0, stdout: "not json", stderr: "" }), /CI_IMPORT_INVALID/);
  const never = () => assert.fail("gh must not run");
  skipped(never, /import_at_close/, setGovernance(root, { ci: { import_at_close: false } }));
});

test("CI at close: no Git remote or no branch naming the CR → skipped without running gh", () => {
  const never = () => assert.fail("gh must not run");
  const local = project({ remote: false });
  assert.match(importCiAtClose(local.root, local.gov, local.cr, { run: never }).skipped, /remote/);
  // Both reasons when gh is missing too (read from PATH, gh is not run).
  const both = importCiAtClose(local.root, local.gov, local.cr, { run: never, ghOnPath: () => false }).skipped;
  assert.match(both, /no Git remote for gh to read and gh is not installed \(not on PATH\)/);
  assert.doesNotMatch(importCiAtClose(local.root, local.gov, local.cr, { run: never, ghOnPath: () => true }).skipped, /not installed/);
  const other = project();
  // CR-0003 is closed on CR-0002's branch: no branch names it.
  assert.match(importCiAtClose(other.root, other.gov, other.patch, { run: never }).skipped, /no branch/);
});

test("CI results kept at an agent close only when they grow: no run removed, no failure rewritten", () => {
  const doc = (runs) => Buffer.from(JSON.stringify({ version: 1, runs }));
  const a = { id: 1, cr: "CR-0001", conclusion: "failure" };
  const b = { id: 2, cr: "CR-0001", conclusion: "success" };
  assert.equal(ciResultsOnlyGrew(null, doc([a])), true, "created");
  assert.equal(ciResultsOnlyGrew(doc([a]), doc([a, b])), true, "a run added");
  assert.equal(ciResultsOnlyGrew(doc([a, { ...b, conclusion: null }]), doc([a, b])), true, "a pending run finished");
  assert.equal(ciResultsOnlyGrew(doc([a, b]), doc([b])), false, "a run removed");
  assert.equal(ciResultsOnlyGrew(doc([a]), doc([{ ...a, conclusion: "success" }])), false, "a failure rewritten");
  assert.equal(ciResultsOnlyGrew(doc([a]), doc([{ ...a, cr: null }])), false, "a failure detached from its CR");
  assert.equal(ciResultsOnlyGrew(doc([a]), Buffer.from("{")), false, "unreadable");
  assert.equal(ciResultsOnlyGrew(doc([a]), null), false, "deleted");
});

test("close commit: the agent may stage the archived CR and the CI results", () => {
  const command = `git add changes .engineering/ci-results.json && git commit -m "docs: close CR-0002" -m "Change-Request: CR-0002"`;
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, command).effect, null);
});

// --- CLI ----------------------------------------------------------------------------------------------------------

test("CLI close: writes metrics.json, says CI_IMPORT_SKIPPED with the manual command and still succeeds", () => {
  const { root, cr } = project({ remote: false });
  syntheticLogs(root);
  const r = spawnSync(process.execPath, [CLI, "change", "close", cr.id, "--by", "Owner", "--met", "all"], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /CI_IMPORT_SKIPPED: .*remote/);
  assert.match(r.stdout, /agd ci import/);
  const closed = findChange(root, loadGovernance(root), cr.id);
  const file = path.join(closed.dir, METRICS_FILE);
  assert.ok(existsSync(file), r.stdout);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).tokens.input, 1400);
  assert.match(r.stdout, new RegExp(`metrics: ${closed.relDir}/${METRICS_FILE}`));
  assert.match(r.stdout, /git add changes && git commit -m "docs: close CR-0002"/);
});
