// CI results as a signal: `agd ci import` turns the JSON of `gh run list` into .engineering/ci-results.json
// (human-only, deterministic), each run attributed to a change request; `agd garden` counts failed runs as
// ci_failed and trust no longer calls a change request clean when one of its runs failed.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PATHS, loadGovernance } from "../../tools/agd/lib/config.mjs";
import { importCiRuns, loadCiResults, parseCiRuns } from "../../tools/agd/lib/ci.mjs";
import { SIGNALS, gardenReport, renderGarden } from "../../tools/agd/lib/garden.mjs";
import { classifyAgd, evaluateEdit, evaluateShell } from "../../tools/agd/lib/policy.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { trustReport } from "../../tools/agd/lib/trust.mjs";

const CLI = path.resolve("tools/agd/agd.mjs");
const DAY = 86400e3;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
const write = (root, rel, text) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const commit = (root, message) => {
  git(root, "add", "-A");
  git(root, "commit", "-qm", message);
  return git(root, "rev-parse", "HEAD");
};
const archived = (root, fields) => {
  const lines = Object.entries(fields).map(([k, v]) => `${k}: ${Array.isArray(v) ? `[${v.map((x) => `"${x}"`).join(", ")}]` : v}`);
  write(root, `changes/archived/${fields.id}-x/change.md`, `---\n${lines.join("\n")}\n---\n# ${fields.id}\n`);
};
const cli = (root, args, input) => {
  const home = mkdtempSync(path.join(os.tmpdir(), "agd-ci-home-"));
  return spawnSync(process.execPath, [CLI, ...args, "--cwd", root], { encoding: "utf8", input, env: { ...process.env, AGD_HOME: home, AGD_STATE_DIR: home } });
};

const COMPONENTS = {
  components: [
    { id: "billing", description: "Invoices", paths: ["src/billing/**"] },
    { id: "core", description: "Domain core", paths: ["src/core/**"] },
  ],
};

/** billing: CR-0001..CR-0003 implemented and otherwise clean; core: CR-0004. A commit with a CR-0002 trailer. */
function project() {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-ci-")), "repo");
  initProject(root, { name: "ci", owners: ["@owner"] });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Tester");
  git(root, "config", "user.email", "t@example.com");
  write(root, "docs/architecture/components.json", JSON.stringify(COMPONENTS, null, 2));
  const clean = (id, scope, days) => archived(root, { id, type: "feature", status: "implemented", scope: [scope], criteria_met: ["AC-1"], closed_at: ago(days) });
  clean("CR-0001", "src/billing/**", 10);
  clean("CR-0002", "src/billing/**", 9);
  clean("CR-0003", "src/billing/**", 8);
  clean("CR-0004", "src/core/**", 7);
  commit(root, "init");
  write(root, "src/billing/invoice.ts", "export const a = 1;\n");
  const trailerSha = commit(root, "feat: invoice\n\nChange-Request: CR-0002");
  return { root, gov: loadGovernance(root), trailerSha };
}

const RECENT = ago(1);
const run = (id, fields = {}) => ({ databaseId: id, headBranch: "main", headSha: "a".repeat(40), conclusion: "success", name: "Engineering gates", createdAt: RECENT, event: "pull_request", ...fields });

test("parseCiRuns accepts the JSON of gh run list and rejects anything else with CI_IMPORT_INVALID", () => {
  assert.equal(parseCiRuns(JSON.stringify([run(1)])).length, 1);
  assert.deepEqual(parseCiRuns("[]"), []);
  const bad = ["not json", "{}", JSON.stringify([{ databaseId: "x" }]), JSON.stringify([run(1, { headSha: "--exec=evil" })]), JSON.stringify([run(1, { createdAt: "yesterday" })]), JSON.stringify([run(1, { conclusion: 3 })])];
  for (const text of bad) assert.throws(() => parseCiRuns(text), (e) => e.code === "CI_IMPORT_INVALID", text);
});

test("ci import attributes each run by branch pattern, then by the trailer of its head commit; others stay unattributed", () => {
  const { root, gov, trailerSha } = project();
  const result = importCiRuns(root, gov, JSON.stringify([
    run(30, { headBranch: "feat/CR-0001-invoices", conclusion: "failure" }),
    run(20, { headBranch: "main", headSha: trailerSha, conclusion: "failure" }),
    run(10, { headBranch: "dependabot/npm", conclusion: "success" }),
  ]));
  assert.deepEqual([result.imported, result.added, result.updated, result.unattributed], [3, 3, 0, 1]);
  const data = loadCiResults(root);
  assert.equal(data.version, 1);
  assert.deepEqual(data.runs.map((r) => [r.id, r.cr]), [[10, null], [20, "CR-0002"], [30, "CR-0001"]]);
  assert.deepEqual(Object.keys(data.runs[0]), ["id", "cr", "branch", "sha", "conclusion", "name", "at", "event"]);
});

test("ci import deduplicates by run id, updates changed runs and writes the same bytes for the same input", () => {
  const { root, gov } = project();
  const file = path.join(root, PATHS.ciResults);
  importCiRuns(root, gov, JSON.stringify([run(2, { headBranch: "CR-0001", conclusion: "" }), run(1)]));
  const first = readFileSync(file, "utf8");
  const again = importCiRuns(root, gov, JSON.stringify([run(1), run(2, { headBranch: "CR-0001", conclusion: "" })]));
  assert.deepEqual([again.added, again.updated], [0, 0]);
  assert.equal(readFileSync(file, "utf8"), first);
  assert.ok(!first.includes("\r"), "LF only");
  const finished = importCiRuns(root, gov, JSON.stringify([run(2, { headBranch: "CR-0001", conclusion: "failure" })]));
  assert.deepEqual([finished.added, finished.updated], [0, 1]);
  assert.equal(loadCiResults(root).runs.length, 2);
  // A clone without the head commit keeps the attribution an earlier import found.
  const trailerSha = git(root, "rev-parse", "HEAD");
  importCiRuns(root, gov, JSON.stringify([run(3, { headSha: trailerSha })]));
  importCiRuns(root, gov, JSON.stringify([run(3, { headSha: "b".repeat(40) })]));
  assert.equal(loadCiResults(root).runs.find((r) => r.id === 3).cr, "CR-0002");
});

test("ci import never attributes a push run of the default branch by its trailer, also on re-import", () => {
  const { root, gov, trailerSha } = project();
  // The trailer of a merge or approval commit on main names a change request, but the run tests main, not that CR.
  importCiRuns(root, gov, JSON.stringify([
    run(1, { headBranch: "main", headSha: trailerSha, event: "push", conclusion: "failure" }),
    run(2, { headBranch: "master", headSha: trailerSha, event: "push", conclusion: "failure" }),
    run(3, { headBranch: "feat/invoices", headSha: trailerSha, event: "push", conclusion: "failure" }),
    run(4, { headBranch: "main", headSha: trailerSha, event: "pull_request" }),
    run(5, { headBranch: "CR-0001-main", event: "push" }),
  ]));
  assert.deepEqual(loadCiResults(root).runs.map((r) => [r.id, r.cr]), [[1, null], [2, null], [3, "CR-0002"], [4, "CR-0002"], [5, "CR-0001"]]);
  const trust = trustReport(root, gov).components.find((c) => c.component === "billing");
  assert.deepEqual(trust.evidence.find((e) => e.cr === "CR-0002").reasons, ["CI failed (1 run)"], "only the feature-branch run counts");
  // An attribution stored by an older agd is recomputed: the run no longer belongs to the change request.
  const file = path.join(root, PATHS.ciResults);
  const data = JSON.parse(readFileSync(file, "utf8"));
  data.runs[0].cr = "CR-0002";
  writeFileSync(file, JSON.stringify(data));
  const again = importCiRuns(root, gov, JSON.stringify([run(1, { headBranch: "main", headSha: "b".repeat(40), event: "push", conclusion: "failure" })]));
  assert.equal(again.updated, 1);
  assert.equal(loadCiResults(root).runs.find((r) => r.id === 1).cr, null);
});

test("ci import treats the branch origin/HEAD names as the default branch too", () => {
  const { root, gov, trailerSha } = project();
  git(root, "update-ref", "refs/remotes/origin/trunk", trailerSha);
  git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  importCiRuns(root, gov, JSON.stringify([run(1, { headBranch: "trunk", headSha: trailerSha, event: "push", conclusion: "failure" })]));
  assert.equal(loadCiResults(root).runs[0].cr, null);
});

test("the results file is human-only and agd ci import is a human command", () => {
  const { gov } = project();
  assert.ok(gov.human_only_paths.includes(PATHS.ciResults));
  assert.equal(evaluateEdit(gov, PATHS.ciResults, {}).effect, "deny");
  assert.equal(classifyAgd(["ci", "import"]).kind, "human");
  assert.equal(classifyAgd(["ci", "import", "--file", "runs.json"]).kind, "human");
  const shell = evaluateShell(gov, "gh run list --json databaseId | node .engineering/agd/agd.mjs ci import");
  assert.equal(shell.effect, "deny");
  assert.equal(shell.code, "AGD_HUMAN_COMMAND");
});

test("garden counts failed runs as ci_failed in the components of the change request; trust marks it not clean", () => {
  const { root, gov, trailerSha } = project();
  importCiRuns(root, gov, JSON.stringify([
    run(1, { headBranch: "CR-0001-a", conclusion: "failure" }),
    run(2, { headBranch: "CR-0001-a", conclusion: "failure" }),
    run(3, { headBranch: "CR-0001-a", conclusion: "success" }),
    run(4, { headSha: trailerSha, conclusion: "cancelled" }),
    run(5, { headBranch: "CR-0004-b", conclusion: "failure", createdAt: ago(60) }),
    run(6, { headBranch: "other", conclusion: "failure" }),
  ]));
  const signal = SIGNALS.find((s) => s.key === "ci_failed");
  assert.deepEqual([signal.weight, signal.source], [2, "repository"]);
  const report = gardenReport(root, gov, {});
  const row = (r, id) => r.components.find((c) => c.component === id);
  assert.equal(row(report, "billing").counts.ci_failed, 2);
  assert.equal(row(report, "core").counts.ci_failed, 1);
  assert.equal(row(report, "(unmapped)").counts.ci_failed, 0, "unattributed runs belong to no component");
  assert.ok(row(report, "billing").evidence.crs.includes("CR-0001"));
  assert.ok(report.sources.repository.some((s) => s.includes(PATHS.ciResults)));
  assert.equal(row(gardenReport(root, gov, { since: "30d" }), "core").counts.ci_failed, 0);
  assert.match(renderGarden(report), /2·ci_failed/);
  const finding = gardenReport(root, gov, { threshold: 1, component: "core" }).findings[0];
  assert.equal(finding.rung, "contract");

  const trust = trustReport(root, gov);
  const why = Object.fromEntries(trust.components.find((c) => c.component === "billing").evidence.map((e) => [e.cr, e]));
  assert.equal(why["CR-0001"].clean, false);
  assert.deepEqual(why["CR-0001"].reasons, ["CI failed (2 runs)"]);
  assert.equal(why["CR-0002"].clean, true, "a cancelled run is not a failure");
  const core = trustReport(root, gov).components.find((c) => c.component === "core");
  assert.deepEqual(core.evidence[0].reasons, ["CI failed (1 run)"]);
});

test("CLI: agd ci import reads stdin or --file and prints the summary; invalid input fails", () => {
  const { root } = project();
  const ok = cli(root, ["ci", "import"], JSON.stringify([run(7, { headBranch: "CR-0003-x", conclusion: "failure" }), run(8)]));
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /2 run\(s\) imported: 2 new, 0 updated, 1 unattributed/);
  write(root, "runs.json", JSON.stringify([run(8, { conclusion: "failure" })]));
  const fromFile = cli(root, ["ci", "import", "--file", path.join(root, "runs.json")]);
  assert.equal(fromFile.status, 0, fromFile.stderr);
  assert.match(fromFile.stdout, /0 new, 1 updated/);
  const bad = cli(root, ["ci", "import"], "{nope");
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /CI_IMPORT_INVALID/);
  const help = cli(root, ["help"]);
  assert.match(help.stdout, /ci import/);
});
