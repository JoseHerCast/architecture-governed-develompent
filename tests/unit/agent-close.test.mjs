// Agent close: an agent may run "agd change close" only when every acceptance criterion is stated as met (none
// waived) and each one has a --replay, with change_control.agent_close on. The guard checks it before the shell
// runs; the CLI checks it again for "--by agent" (defence in depth) and records closed_by: agent.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_GOVERNANCE, PATHS, loadGovernance } from "../../tools/agd/lib/config.mjs";
import { approveChange, closeChange, createChange, findChange } from "../../tools/agd/lib/changes.mjs";
import { renderPlan } from "../../tools/agd/lib/plan.mjs";
import { agentCloseProblems, evaluateShell } from "../../tools/agd/lib/policy.mjs";
import { initProject, renderClaudeSettings } from "../../tools/agd/lib/scaffold.mjs";
import { readJsonc, writeJson } from "../../tools/agd/lib/util.mjs";

const CLI = path.resolve("tools/agd/agd.mjs");
const VENDORED = "node .engineering/agd/agd.mjs";
const PRD = "docs/design/prd/prd.md";

// --- Policy: the guard's pre-check of the parsed command ---------------------------------------------------

const criteriaOf = (id) => {
  if (id === "CR-0002") return ["AC-1", "AC-2"];
  if (id === "CR-0003") return []; // a patch without criteria
  throw new Error(`${id} not found`);
};
const ctx = { closeCriteria: criteriaOf };
const close = (args) => `${VENDORED} change close ${args}`;
const FULL = `CR-0002 --by agent --met all --replay "AC-1=check-triage --alert 42" --replay "AC-2=pass"`;

test("agent close policy: allowed with every criterion met and replayed, also followed by the close commit", () => {
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, close(FULL), ctx).effect, null);
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, close(`CR-0002 --by=agent --met AC-1,AC-2 --replay AC-1=pass --replay "AC-2=pass --json"`), ctx).effect, null);
  const withCommit = `${close(FULL)} && git add changes && git commit -m "docs: close CR-0002" -m "Change-Request: CR-0002"`;
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, withCommit, ctx).effect, null);
  assert.deepEqual(agentCloseProblems(DEFAULT_GOVERNANCE, ["AC-1", "AC-2"], { by: "agent", met: ["all"], replay: ["AC-1=pass", "AC-2=pass"] }), []);
});

test("agent close policy: anything short of full replay proof stays AGD_HUMAN_COMMAND and says what is missing", () => {
  const denied = (args, why, gov = DEFAULT_GOVERNANCE, context = ctx) => {
    const d = evaluateShell(gov, close(args), context);
    assert.equal(d.effect, "deny", args);
    assert.equal(d.code, "AGD_HUMAN_COMMAND", args);
    assert.match(d.message, why, `${args}\n${d.message}`);
    assert.match(d.message, /!agd change close/, "the human still gets the command to type");
  };
  denied(`CR-0002 --by agent --met all --replay AC-1=pass`, /needs a --replay for AC-2/);
  denied(`CR-0002 --by agent --met AC-1 --waived AC-2 --reason "AC-2=later" --replay AC-1=pass --replay AC-2=pass`, /waived/);
  denied(`CR-0002 --by agent --met AC-1 --replay AC-1=pass --replay AC-2=pass`, /AC-2 is not stated as met/);
  denied(`CR-0002 --met all --replay AC-1=pass --replay AC-2=pass`, /--by agent/);
  denied(`CR-0002 --by Owner --met all --replay AC-1=pass --replay AC-2=pass`, /--by agent/);
  denied(`${FULL} --status withdrawn`, /implemented/);
  denied(`CR-0003 --by agent`, /no acceptance criteria/);
  denied(`CR-0009 --by agent --met all --replay AC-1=pass`, /CR-0009/);
  denied(`${FULL} --cwd ../other`, /--cwd/);
  denied(FULL, /agent_close/, { ...DEFAULT_GOVERNANCE, change_control: { ...DEFAULT_GOVERNANCE.change_control, agent_close: false } });
  denied(FULL, /cannot read the change request/, DEFAULT_GOVERNANCE, {});
});

test("agent close policy: only the direct form; a wrapped close or a human command inside it is denied", () => {
  for (const command of [
    `bash -c "agd change close ${FULL.replace(/"/g, "'")}"`,
    `${VENDORED} change close CR-0002 --by agent --met all --replay "AC-1=$(agd change approve CR-0003)" --replay AC-2=pass`,
    `${close(FULL)} && agd change approve CR-0003`,
  ]) {
    const d = evaluateShell(DEFAULT_GOVERNANCE, command, ctx);
    assert.equal(d.effect, "deny", command);
    assert.equal(d.code, "AGD_HUMAN_COMMAND", command);
  }
  // Other human-only change commands are unaffected by the agent close.
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, `${VENDORED} change approve CR-0002 --by agent`, ctx).effect, "deny");
});

// --- CLI: defence in depth and the record of who closed ------------------------------------------------------

const CONTROL = `import { mkdirSync, writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
mkdirSync("out", { recursive: true });
writeFileSync("out/args.json", JSON.stringify(argv));
if (argv[0] === "fail") { console.error("check failed"); process.exit(3); }
`;

const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const agd = (root, ...args) => spawnSync("node", [CLI, ...args], { cwd: root, encoding: "utf8" });
const write = (root, rel, text) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
function setGovernance(root, patch) {
  const file = path.join(root, PATHS.governance);
  const gov = readJsonc(file);
  for (const [k, v] of Object.entries(patch)) gov[k] = { ...(gov[k] ?? {}), ...v };
  writeJson(file, gov);
  return loadGovernance(root);
}

/** Accepted baseline, approved CR-0002 (patch, AC-1 and AC-2) and CR-0003 (patch, no criteria), control CLI tools/ctl.mjs. */
function project() {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-agent-close-")), "repo");
  initProject(root, { name: "agent-close", owners: ["@owner"] });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Tester");
  git(root, "config", "user.email", "t@example.com");
  write(root, ".gitignore", "out/\n");
  write(root, "tools/ctl.mjs", CONTROL);
  let gov = setGovernance(root, { verification: { control_cli: "node tools/ctl.mjs" } });
  const base = createChange(root, gov, { title: "Initial baseline", type: "structural", scope: ["src/**"], introduces: ["FR-1"], acceptance: [{ ids: ["FR-1"], text: "Analysts can triage an alert." }] });
  write(root, PRD, "## Requirements\n\n#### FR-1: Triage alerts\n\nAnalysts triage alerts.\n");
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
  approveChange(root, gov, cr.id, { by: "Owner" });
  const patch = createChange(root, gov, { title: "Fix typo", type: "patch", scope: ["src/triage/**"] });
  approveChange(root, gov, patch.id, { by: "Owner" });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  gov = loadGovernance(root);
  return { root, gov, cr, patch };
}

test("agent close CLI: --by agent is refused without full replay proof (CR_AGENT_CLOSE_REFUSED), nothing archived", () => {
  const { root, gov, cr, patch } = project();
  const refused = (opts, why, g = gov) =>
    assert.throws(() => closeChange(root, g, opts.id ?? cr.id, { by: "agent", ...opts }), (e) => e.code === "CR_AGENT_CLOSE_REFUSED" && why.test(e.message), `${JSON.stringify(opts)}`);
  refused({ met: ["all"], replay: ["AC-1=pass"] }, /--replay for AC-2/);
  refused({ met: ["AC-1"], waived: ["AC-2"], reasons: ["AC-2=later"], replay: ["AC-1=pass"] }, /waived/);
  refused({ met: ["all"], replay: ["AC-1=pass", "AC-2=pass"], status: "withdrawn" }, /implemented/);
  refused({ id: patch.id }, /no acceptance criteria/);
  refused({ met: ["all"], replay: ["AC-1=pass", "AC-2=pass"] }, /agent_close/, setGovernance(root, { change_control: { agent_close: false } }));
  assert.equal(findChange(root, loadGovernance(root), cr.id).state, "approved");
  assert.ok(!existsSync(path.join(root, "out/args.json")), "no replay ran before the refusal");
});

test("agent close CLI: full proof closes, runs every replay and records closed_by: agent", () => {
  const { root, cr } = project();
  const r = agd(root, "change", "close", cr.id, "--by", "agent", "--met", "all", "--replay", "AC-1=pass --json", "--replay", "AC-2=pass");
  assert.equal(r.status, 0, r.stderr);
  const closed = findChange(root, loadGovernance(root), cr.id);
  assert.equal(closed.state, "archived");
  assert.equal(closed.meta.closed_by, "agent");
  assert.deepEqual(closed.meta.criteria_replay, ["AC-1=pass --json", "AC-2=pass"]);
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, "out/args.json"), "utf8")), ["pass"], "the replays ran at close");
  const stamp = readJsonc(path.join(root, PATHS.cliActivity));
  assert.equal(stamp.actor, "agent", "the guard can tell an agent close from a human command");
  assert.equal(stamp.cr, cr.id);
});

test("agent close CLI: refused while the implementation is not committed (the replays would prove the working tree, CI replays the commit)", () => {
  const FULL_PROOF = { by: "agent", met: ["all"], replay: ["AC-1=pass", "AC-2=pass"] };
  for (const dirty of [
    (root) => write(root, "tools/ctl.mjs", `${CONTROL}// changed\n`), // a tracked modification (the control CLI itself)
    (root) => write(root, "src/triage/enrich.mjs", "export const x = 1;\n"), // an untracked file in the CR scope
  ]) {
    const { root, gov, cr } = project();
    dirty(root);
    assert.throws(
      () => closeChange(root, gov, cr.id, FULL_PROOF),
      (e) => e.code === "CR_AGENT_CLOSE_REFUSED" && /commit the implementation first/.test(e.message) && /(tools\/ctl\.mjs|src\/triage\/enrich\.mjs)/.test(e.message) && /Change-Request: CR-0002/.test(e.message),
    );
    assert.equal(findChange(root, gov, cr.id).state, "approved", "nothing archived");
    assert.ok(!existsSync(path.join(root, "out/args.json")), "no replay ran before the refusal");
  }
});

test("agent close CLI: uncommitted files under changes/ and ignored files do not block the close", () => {
  const { root, gov, cr } = project();
  write(root, "changes/notes.md", "left by the approval\n");
  write(root, "out/stale.json", "{}\n"); // ignored by .gitignore
  assert.equal(closeChange(root, gov, cr.id, { by: "agent", met: ["all"], replay: ["AC-1=pass", "AC-2=pass"] }).meta.closed_by, "agent");
});

test("agent close CLI: a human close with uncommitted files closes and warns to commit them", () => {
  const { root, cr } = project();
  write(root, "src/triage/enrich.mjs", "export const x = 1;\n");
  const r = agd(root, "change", "close", cr.id, "--by", "Owner", "--met", "all", "--replay", "AC-1=pass", "--replay", "AC-2=pass");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /⚠ uncommitted files outside changes\/: src\/triage\/enrich\.mjs/);
  assert.equal(findChange(root, loadGovernance(root), cr.id).state, "archived");
});

test("agent close CLI: a failing replay still refuses with CR_REPLAY_FAILED", () => {
  const { root, gov, cr } = project();
  assert.throws(() => closeChange(root, gov, cr.id, { by: "agent", met: ["all"], replay: ["AC-1=pass", "AC-2=fail"] }), { code: "CR_REPLAY_FAILED" });
  assert.equal(findChange(root, gov, cr.id).state, "approved");
});

test("agent close CLI: a human close is unchanged (waivers, evidence, switch off)", () => {
  const { root, cr, patch } = project();
  const off = setGovernance(root, { change_control: { agent_close: false } });
  const closed = closeChange(root, off, cr.id, { by: "Owner", met: ["AC-1"], waived: ["AC-2"], reasons: ["AC-2=no environment"], evidence: ["AC-1=tests/a.test.mjs: 3 passed"] });
  assert.equal(closed.meta.closed_by, "Owner");
  assert.equal(closeChange(root, off, patch.id, { by: "Owner" }).meta.closed_by, "Owner");
  assert.notEqual(agd(root, "change", "close", cr.id, "--by", "Owner").status, 0, "already archived; the CLI still stamps it");
  assert.notEqual(readJsonc(path.join(root, PATHS.cliActivity)).actor, "agent", "a human command is stamped as the human's");
});

// --- Work order: the agent closes when every criterion has a replay ------------------------------------------

test("plan: with a control CLI the work order gives the agent close command and the close commit", () => {
  const { root, gov, cr } = project();
  const plan = renderPlan(root, gov, cr.id);
  assert.match(plan, /node \.engineering\/agd\/agd\.mjs change close CR-0002 --by agent --met all --replay "AC-1=<args>" --replay "AC-2=<args>"/);
  assert.match(plan, /git add changes && git commit -m "docs: close CR-0002" -m "Change-Request: CR-0002"/);
  assert.match(plan, /First commit the implementation[^\n]*-m "Change-Request: CR-0002"[^\n]*refuses while/, "the implementation is committed before the agent close");
  assert.ok(plan.indexOf("First commit the implementation") < plan.indexOf("--by agent"), "commit, then close");
  assert.match(plan, /agd change close CR-0002 --met AC-1,AC-2/, "the human command stays for anything short of full proof");
  assert.doesNotMatch(renderPlan(root, setGovernance(root, { change_control: { agent_close: false } }), cr.id), /--by agent/);
  assert.doesNotMatch(renderPlan(root, setGovernance(root, { change_control: { agent_close: true }, verification: { control_cli: "" } }), cr.id), /--by agent/);
});

test("defaults: change_control.agent_close is true", () => {
  assert.equal(DEFAULT_GOVERNANCE.change_control.agent_close, true);
});

test("shell paths: a commit message is not a path, the rest of the command still is", () => {
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, `git add changes && git commit -m "docs: close CR-0002" -m "Change-Request: CR-0002"`).effect, null);
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, `git commit -m "docs: x" && echo x > docs/a.md`).code, "AGD_SHELL_PROTECTED");
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, `echo "docs: x" > docs/a.md`).code, "AGD_SHELL_PROTECTED");
  // A message that can run a command substitution is not inert, so its text is still scanned.
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, `git commit -m "$(echo x > docs/a.md)"`).code, "AGD_SHELL_PROTECTED");
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, "git commit -m \"`echo x > docs/a.md`\"").code, "AGD_SHELL_PROTECTED");
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, `git commit -m 'docs: $(literal)'`).effect, null);
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, `echo "$(echo x > docs/a.md)"`).code, "AGD_SHELL_PROTECTED");
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, `cat docs/a.md`).effect, null);
});

test("Claude Code: the generated settings keep denying change close (patterns cannot check the replays)", () => {
  const deny = JSON.parse(renderClaudeSettings(DEFAULT_GOVERNANCE)).permissions.deny;
  assert.ok(deny.includes("Bash(node .engineering/agd/agd.mjs change close:*)"));
});
