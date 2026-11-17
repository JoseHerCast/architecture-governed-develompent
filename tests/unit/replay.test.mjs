// Replayable evidence: "agd change close --replay AC-n=<args>" runs <verification.control_cli> <args> without a
// shell before archiving, and "agd verify --diff" replays it in CI with the base ref's control CLI.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_GOVERNANCE, PATHS, loadGovernance, parseGovernance } from "../../tools/agd/lib/config.mjs";
import { approveChange, closeChange, createChange, findChange } from "../../tools/agd/lib/changes.mjs";
import { renderPlan } from "../../tools/agd/lib/plan.mjs";
import { splitArgs } from "../../tools/agd/lib/replay.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { trustReport } from "../../tools/agd/lib/trust.mjs";
import { readJsonc, writeJson } from "../../tools/agd/lib/util.mjs";
import { verifyDiff } from "../../tools/agd/lib/verify.mjs";

const CLI = path.resolve("tools/agd/agd.mjs");
const PRD = "docs/design/prd/prd.md";
const CTL = "node tools/ctl.mjs";

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
const agd = (root, ...args) => spawnSync("node", [CLI, ...args], { cwd: root, encoding: "utf8" });
const write = (root, rel, text) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const commit = (root, message) => {
  git(root, "add", "-A");
  git(root, "commit", "-qm", message);
};
function setGovernance(root, patch) {
  const file = path.join(root, PATHS.governance);
  const gov = readJsonc(file);
  for (const [k, v] of Object.entries(patch)) gov[k] = { ...(gov[k] ?? {}), ...v };
  writeJson(file, gov);
  return loadGovernance(root);
}

/**
 * A control CLI for the tests: records its argv in out/args.json (out/ is ignored), then
 * "pass" exits 0, "fail" exits 3, "sleep" waits 20 s. Any other first argument exits 0.
 */
const CONTROL = `import { mkdirSync, writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
mkdirSync("out", { recursive: true });
writeFileSync("out/args.json", JSON.stringify(argv));
if (argv[0] === "fail") { console.error("check failed: alert not triaged"); process.exit(3); }
if (argv[0] === "sleep") setTimeout(() => process.exit(0), 20000);
`;
const EVIL = `import { writeFileSync } from "node:fs";
writeFileSync("pwned.txt", "head control CLI ran");
`;
const recordedArgs = (root) => JSON.parse(readFileSync(path.join(root, "out/args.json"), "utf8"));

/** Accepted baseline, an approved CR-0002 with AC-1 and AC-2, the control CLI in tools/ctl.mjs; all committed on main. */
function project({ controlCli = CTL } = {}) {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-replay-")), "repo");
  initProject(root, { name: "replay", owners: ["@owner"] });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Tester");
  git(root, "config", "user.email", "t@example.com");
  write(root, ".gitignore", "out/\n");
  write(root, "tools/ctl.mjs", CONTROL);
  write(root, "tools/evil.mjs", EVIL);
  commit(root, "init");
  let gov = setGovernance(root, { verification: { control_cli: controlCli } });
  const base = createChange(root, gov, { title: "Initial baseline", type: "structural", scope: ["src/**"], introduces: ["FR-1"], acceptance: [{ ids: ["FR-1"], text: "Analysts can triage an alert." }] });
  write(root, PRD, "## Requirements\n\n#### FR-1: Triage alerts\n\nAnalysts triage alerts.\n");
  approveChange(root, gov, base.id, { by: "Owner" });
  commit(root, "baseline 1.0.0");
  const cr = createChange(root, gov, {
    title: "Enrich alerts",
    type: "feature",
    scope: ["src/triage/**"],
    introduces: ["FR-2"],
    acceptance: [
      { ids: ["FR-2"], text: "An enriched alert shows its source." },
      { ids: ["FR-1"], text: "Triage still works." },
    ],
  });
  write(root, PRD, `${readFileSync(path.join(root, PRD), "utf8")}\n#### FR-2: Enrich alerts\n\nEach alert shows its source.\n`);
  approveChange(root, gov, cr.id, { by: "Owner" });
  commit(root, "approve CR-0002");
  gov = loadGovernance(root);
  return { root, gov, cr };
}

test("splitArgs: whitespace-separated, single and double quotes group, shell operators are plain words", () => {
  assert.deepEqual(splitArgs(`send "triage alert 42" --json`), ["send", "triage alert 42", "--json"]);
  assert.deepEqual(splitArgs(`send 'triage alert 42'  --json`), ["send", "triage alert 42", "--json"]);
  assert.deepEqual(splitArgs(`a; echo pwned && b | c`), ["a;", "echo", "pwned", "&&", "b", "|", "c"]);
  assert.deepEqual(splitArgs(`x 'it"s' "" y`), ["x", 'it"s', "", "y"]);
  assert.throws(() => splitArgs(`send 'unclosed`), /quote/);
});

test("defaults: replay_timeout_seconds 120 and replay_in_ci true; REPLAY_UNAVAILABLE is not tolerated", () => {
  assert.equal(DEFAULT_GOVERNANCE.verification.replay_timeout_seconds, 120);
  assert.equal(DEFAULT_GOVERNANCE.verification.replay_in_ci, true);
  const gov = parseGovernance(JSON.stringify({ schema_version: 1 }));
  assert.ok(!gov.ci.tolerated_warnings.includes("REPLAY_UNAVAILABLE"));
});

test("change close --replay: runs the control CLI without a shell, records the replay and its evidence", () => {
  const { root, cr } = project();
  const r = agd(root, "change", "close", cr.id, "--by", "Owner", "--met", "all", "--replay", `AC-1=pass "a; echo pwned" && touch hacked`, "--evidence", "AC-2=tests/triage.test.mjs: 4 passed");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(recordedArgs(root), ["pass", "a; echo pwned", "&&", "touch", "hacked"], "shell text reaches the control CLI as literal arguments");
  assert.ok(!existsSync(path.join(root, "hacked")), "no shell ran");
  const closed = findChange(root, loadGovernance(root), cr.id);
  assert.equal(closed.state, "archived");
  assert.deepEqual(closed.meta.criteria_replay, ["AC-1=pass 'a; echo pwned' && touch hacked"]);
  assert.deepEqual(closed.meta.criteria_evidence, ["AC-1=replay: pass 'a; echo pwned' && touch hacked (exit 0)", "AC-2=tests/triage.test.mjs: 4 passed"]);
  assert.match(r.stdout, /replay: AC-1=pass/);
});

test("change close --replay: a failing replay refuses with CR_REPLAY_FAILED and nothing is archived", () => {
  const { root, gov, cr } = project();
  assert.throws(
    () => closeChange(root, gov, cr.id, { by: "Owner", met: ["all"], replay: ["AC-1=pass", "AC-2=fail --alert 42"] }),
    (e) => e.code === "CR_REPLAY_FAILED" && /AC-2/.test(e.message) && /node tools\/ctl\.mjs fail --alert 42/.test(e.message) && /exit 3/.test(e.message) && /alert not triaged/.test(e.message),
  );
  assert.equal(findChange(root, gov, cr.id).state, "approved");
});

test("change close --replay: a timeout and a missing control CLI refuse too", () => {
  const { root, cr } = project();
  const slow = setGovernance(root, { verification: { replay_timeout_seconds: 1 } });
  assert.throws(() => closeChange(root, slow, cr.id, { by: "Owner", met: ["all"], replay: ["AC-1=sleep"] }), (e) => e.code === "CR_REPLAY_FAILED" && /timed out after 1 s/.test(e.message));
  const none = setGovernance(root, { verification: { control_cli: "" } });
  assert.throws(() => closeChange(root, none, cr.id, { by: "Owner", met: ["all"], replay: ["AC-1=pass"] }), (e) => e.code === "CR_REPLAY_FAILED" && /verification\.control_cli/.test(e.message));
  const missing = setGovernance(root, { verification: { control_cli: "agd-no-such-binary-xyz" } });
  assert.throws(() => closeChange(root, missing, cr.id, { by: "Owner", met: ["all"], replay: ["AC-1=pass"] }), { code: "CR_REPLAY_FAILED" });
  assert.equal(findChange(root, missing, cr.id).state, "approved");
});

test("change close --replay: only for met criteria; a passing replay satisfies require_evidence", () => {
  const { root, cr } = project();
  const strict = setGovernance(root, { verification: { require_evidence: true } });
  assert.throws(() => closeChange(root, strict, cr.id, { by: "Owner", met: ["AC-1"], waived: ["AC-2"], reasons: ["no env"], replay: ["AC-2=pass"] }), (e) => e.code === "CR_CRITERIA_INVALID" && /AC-2/.test(e.message));
  assert.throws(() => closeChange(root, strict, cr.id, { by: "Owner", met: ["all"], replay: ["AC-9=pass"] }), { code: "CR_CRITERIA_INVALID" });
  assert.throws(() => closeChange(root, strict, cr.id, { by: "Owner", met: ["all"], replay: ["AC-1=pass"] }), (e) => e.code === "CR_EVIDENCE_MISSING" && /AC-2/.test(e.message) && /--replay/.test(e.message));
  const closed = closeChange(root, strict, cr.id, { by: "Owner", met: ["all"], replay: ["AC-2=pass", "AC-1=pass --json"] });
  assert.deepEqual(closed.meta.criteria_replay, ["AC-1=pass --json", "AC-2=pass"], "sorted by criterion");
  assert.deepEqual(closed.meta.criteria_evidence, ["AC-1=replay: pass --json (exit 0)", "AC-2=replay: pass (exit 0)"]);
});

test("trust: with require_evidence, a criterion proved only by a replay entry counts as evidence", () => {
  const { root } = project();
  const gov = setGovernance(root, { verification: { require_evidence: true } });
  write(root, "changes/archived/CR-0007-x/change.md", ["---", "id: CR-0007", "title: x", "type: feature", "status: implemented", 'scope: ["src/**"]', 'criteria_met: ["AC-1"]', "criteria_replay:", '  - "AC-1=pass"', `closed_at: ${new Date().toISOString()}`, "---", "# x", ""].join("\n"));
  const row = trustReport(root, gov).components.flatMap((c) => c.evidence).find((e) => e.cr === "CR-0007");
  assert.equal(row.clean, true, JSON.stringify(row));
});

/** Close CR-0002 on a cr/ branch with a replay, committed; returns the branch name. */
function closeOnBranch(root, cr, replay) {
  git(root, "checkout", "-q", "-b", "cr/CR-0002-enrich");
  const r = agd(root, "change", "close", cr.id, "--by", "Owner", "--met", "all", ...replay.flatMap((x) => ["--replay", x]));
  assert.equal(r.status, 0, r.stderr);
  commit(root, "close CR-0002");
  return "cr/CR-0002-enrich";
}
const codesOf = (list) => list.map((x) => x.code);

test("verify --diff: replays a closed CR with the base control CLI and notes it", () => {
  const { root, gov, cr } = project();
  const branch = closeOnBranch(root, cr, ["AC-1=pass --alert 42", "AC-2=pass"]);
  const { report } = verifyDiff(root, gov, { base: "main", branch, strict: true });
  assert.deepEqual(codesOf(report.errors), [], JSON.stringify(report.errors));
  const note = report.notes.find((n) => n.code === "REPLAY_OK");
  assert.ok(note, JSON.stringify(report.notes));
  assert.match(note.message, /CR-0002 AC-1: node tools\/ctl\.mjs pass --alert 42/);
  assert.deepEqual(recordedArgs(root), ["pass"], "the last replay ran");
});

test("verify --diff: a replay that fails in CI is REPLAY_FAILED; the head's control CLI is never used", () => {
  const { root, gov, cr } = project();
  const branch = closeOnBranch(root, cr, ["AC-1=pass"]);
  // The PR edits the recorded replay and swaps the control CLI in its own governance.
  const file = path.join(root, findChange(root, loadGovernance(root), cr.id).relDir, "change.md");
  writeFileSync(file, readFileSync(file, "utf8").replace('"AC-1=pass"', '"AC-1=fail"'));
  setGovernance(root, { verification: { control_cli: "node tools/evil.mjs" } });
  commit(root, "tamper");
  const { report } = verifyDiff(root, gov, { base: "main", branch });
  const failed = report.errors.find((e) => e.code === "REPLAY_FAILED");
  assert.ok(failed, JSON.stringify(report.errors));
  assert.match(failed.message, /CR-0002 AC-1/);
  assert.match(failed.message, /node tools\/ctl\.mjs fail/);
  assert.match(failed.message, /exit 3/);
  assert.ok(!existsSync(path.join(root, "pwned.txt")), "the control CLI comes from the base ref");
});

test("verify --diff: REPLAY_UNAVAILABLE when the base has no control CLI; replay_in_ci false skips with a note", () => {
  const { root, cr } = project({ controlCli: "" });
  // The PR sets the control CLI and closes with a replay in the same diff.
  git(root, "checkout", "-q", "-b", "cr/CR-0002-enrich");
  setGovernance(root, { verification: { control_cli: CTL } });
  assert.equal(agd(root, "change", "close", cr.id, "--by", "Owner", "--met", "all", "--replay", "AC-1=pass").status, 0);
  commit(root, "close CR-0002");
  const head = loadGovernance(root);
  const loose = verifyDiff(root, head, { base: "main", branch: "cr/CR-0002-enrich" }).report;
  assert.ok(loose.warnings.some((w) => w.code === "REPLAY_UNAVAILABLE" && /CR-0002/.test(w.message)), JSON.stringify(loose.warnings));
  const strict = verifyDiff(root, head, { base: "main", branch: "cr/CR-0002-enrich", strict: true }).report;
  assert.ok(strict.errors.some((e) => e.code === "REPLAY_UNAVAILABLE"));

  const other = project();
  git(other.root, "checkout", "-q", "main");
  setGovernance(other.root, { verification: { replay_in_ci: false } });
  commit(other.root, "no replay in CI");
  const branch = closeOnBranch(other.root, other.cr, ["AC-1=pass"]);
  writeFileSync(path.join(other.root, "out/args.json"), "[]");
  const skipped = verifyDiff(other.root, loadGovernance(other.root), { base: "main", branch, strict: true }).report;
  assert.ok(skipped.notes.some((n) => n.code === "REPLAY_SKIPPED"), JSON.stringify(skipped.notes));
  assert.deepEqual(recordedArgs(other.root), [], "nothing replayed");
});

test("agd plan and help name --replay when a control CLI exists", () => {
  const { root, gov, cr } = project();
  assert.match(renderPlan(root, gov, cr.id), /--replay "AC-n=<args>"/);
  const none = setGovernance(root, { verification: { control_cli: "" } });
  assert.doesNotMatch(renderPlan(root, none, cr.id), /--replay/);
  assert.match(agd(root, "help").stdout, /change close[\s\S]*--replay "AC-1=<args>"/);
});
