// Escalation on lack of progress: failing verification runs in a row move a session to the next model of its
// chain; with none left, the agent is told to stop and report. Library functions, then the guard with a fake host.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { PATHS } from "../../tools/agd/lib/config.mjs";
import {
  createStallTracker,
  escalationNote,
  escalationSettings,
  escalationTarget,
  invalidEscalationPatterns,
  shellExitCode,
  verificationKind,
} from "../../tools/agd/lib/escalation.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { readJsonc, writeJson } from "../../tools/agd/lib/util.mjs";

const all = () => true;

test("escalation settings: three failures by default, 0 switches it off, commands are kept as patterns", () => {
  assert.deepEqual(escalationSettings({}), { after_failures: 3, commands: [] });
  assert.equal(escalationSettings({ escalation: { after_failures: 0 } }).after_failures, 0);
  assert.equal(escalationSettings({ escalation: { after_failures: "nonsense" } }).after_failures, 3);
  assert.deepEqual(escalationSettings({ escalation: { commands: "^npm test" } }).commands, ["^npm test"]);
  assert.deepEqual(invalidEscalationPatterns({ escalation: { commands: ["^ok", "(unclosed"] } }).map((p) => p.pattern), ["(unclosed"]);
});

test("verification commands: the CI command, the control CLI, and the configured patterns; nothing else", () => {
  const gov = { ci: { verification_command: "npm test" }, verification: { control_cli: "node tools/ctl.mjs" } };
  const settings = { commands: ["\\bpytest\\b", "(broken"] };
  assert.equal(verificationKind("npm test -- --grep triage", gov, settings), "ci.verification_command");
  assert.equal(verificationKind("node tools/ctl.mjs doctor", gov, settings), "verification.control_cli");
  assert.equal(verificationKind("python -m pytest tests/", gov, settings), "escalation.commands");
  assert.equal(verificationKind("ls -la", gov, settings), null);
  assert.equal(verificationKind("npm test", {}, { commands: [] }), null, "nothing configured: nothing counts");
});

test("exit code: read from the completed shell call as OpenCode 2.2.5 reports it; a refused call has none", () => {
  assert.equal(shellExitCode({ status: "completed", result: { metadata: { exit: 3 } } }), 3);
  assert.equal(shellExitCode({ status: "completed", result: { output: { exit: 0 } } }), 0);
  assert.equal(shellExitCode({ status: "completed", result: { content: "Exited with code 3" } }), null);
  assert.equal(shellExitCode({ status: "error", error: { message: "denied" } }), null);
});

test("stall tracker: a passing run ends the streak; leaving a model resets it and remembers the model", () => {
  const t = createStallTracker();
  assert.equal(t.record("s", true), 1);
  assert.equal(t.record("s", true), 2);
  assert.equal(t.record("s", false), 0);
  assert.equal(t.record("s", true), 1);
  assert.equal(t.record("other", true), 1, "streaks are per session");
  t.stalled("s", "go/a");
  assert.equal(t.record("s", true), 1);
  assert.deepEqual(t.stalledOn("s"), ["go/a"]);
});

test("escalation target: the next link the session has not stalled on, skipping unavailable providers; null at the end", () => {
  const chain = ["claude-agent/opus", "openai/gpt", "opencode-go/kimi", "opencode-go/glm"];
  assert.equal(escalationTarget(chain, "opencode-go/kimi", [], all), "claude-agent/opus");
  assert.equal(escalationTarget(chain, "opencode-go/kimi", ["claude-agent/opus"], all), "openai/gpt");
  assert.equal(escalationTarget(chain, "opencode-go/kimi", [], (p) => p !== "claude-agent"), "openai/gpt", "a paused provider is skipped");
  assert.equal(escalationTarget(chain, "opencode-go/glm", ["claude-agent/opus", "openai/gpt", "opencode-go/kimi"], all), null);
  assert.equal(escalationTarget(["claude-agent/opus#high"], "claude-agent/opus#high", [], all), null, "the variant is part of the model");
});

test("escalation note: names both models when it moved, asks to stop and report when nothing is left", () => {
  assert.match(escalationNote({ failures: 3, from: "a/x", to: "b/y", kind: "ci.verification_command" }), /^AGD_NO_PROGRESS: 3 .*from a\/x to b\/y.*root cause/s);
  assert.match(escalationNote({ failures: 3, from: "a/x", to: null, kind: "ci.verification_command" }), /Stop changing code\. Report to the human/);
});

// --- The guard ---------------------------------------------------------------------------------------------

async function setup({ mode = "correct", escalation, verification_command = "npm test" } = {}) {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-escalation-")), "p");
  initProject(root, {});
  const govFile = path.join(root, PATHS.governance);
  const gov = readJsonc(govFile);
  writeJson(govFile, { ...gov, ci: { ...gov.ci, verification_command }, runtime: { ...gov.runtime, session_decisions: false } });
  writeFileSync(
    path.join(root, PATHS.models),
    JSON.stringify({
      schema_version: 1,
      mode,
      roles: { implementation: { models: ["opencode-go/kimi-k2.7-code", "openai/gpt-6.1-sol", "opencode-go/glm-5.3-flash"] } },
      agents: { "gentle-ai-worker": "implementation" },
      ...(escalation ? { escalation } : {}),
    }),
  );
  const hooks = {};
  const on = (key, cb) => ((hooks[key] ??= []).push(cb), { dispose() {} });
  const switched = [];
  const ctx = {
    location: { directory: root },
    agent: { transform: async (cb) => (cb({ get: () => undefined, update: () => {}, list: () => [] }), { dispose() {} }) },
    tool: { hook: async (name, cb) => on(`tool.${name}`, cb) },
    session: { hook: async (name, cb) => on(`session.${name}`, cb), get: async ({ sessionID }) => ({ id: sessionID }), switchModel: async (req) => switched.push(req) },
    permission: { hook: async (name, cb) => on(`permission.${name}`, cb) },
  };
  // Limits and pauses live in the user's state directory: keep the real one out of the test.
  process.env.AGD_STATE_DIR = mkdtempSync(path.join(os.tmpdir(), "agd-state-"));
  const plugin = (await import(pathToFileURL(path.join(root, ".opencode/plugins/agd-guard.js")).href)).default;
  await plugin.setup(ctx);
  const fire = async (key, payload) => {
    for (const cb of hooks[key] ?? []) await cb(payload);
    return payload;
  };
  const request = (model, sessionID = "s1") => fire("session.model.request", { kind: "primary", agent: "gentle-ai-worker", sessionID, model });
  const shell = (command, exit, sessionID = "s1") =>
    fire("tool.execute.after", { tool: "shell", agent: "gentle-ai-worker", sessionID, id: `c-${Math.random()}`, input: { command }, status: "completed", result: { content: [{ type: "text", text: "output" }], metadata: { exit } } });
  const routing = () => {
    const f = path.join(root, PATHS.routingLog);
    return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  };
  const noteOf = (call) => call.result.content.map((p) => p.text).join("\n");
  return { request, shell, switched, routing, noteOf, fire };
}

test("guard: three failing verification runs in a row move the session to the next model and tell the agent", async () => {
  const { request, shell, switched, routing, noteOf } = await setup();
  await request({ providerID: "opencode-go", id: "kimi-k2.7-code" });
  await shell("npm test", 1);
  await shell("ls", 1); // not a verification command: neither counts nor breaks the streak
  const second = await shell("npm test", 1);
  assert.equal(switched.length, 0);
  assert.doesNotMatch(noteOf(second), /AGD_NO_PROGRESS/);
  const third = await shell("npm test", 1);
  assert.deepEqual(switched, [{ sessionID: "s1", model: { id: "gpt-6.1-sol", providerID: "openai" } }]);
  assert.match(noteOf(third), /AGD_NO_PROGRESS: 3 .*from opencode-go\/kimi-k2.7-code to openai\/gpt-6.1-sol/s);
  const e = routing().find((x) => x.event === "escalation");
  assert.equal(e.from, "opencode-go/kimi-k2.7-code");
  assert.equal(e.to, "openai/gpt-6.1-sol");
  assert.equal(e.failures, 3);
  assert.equal(e.kind, "ci.verification_command");
  assert.equal(e.role, "implementation");
});

test("guard: a passing run ends the streak; a refused call never counts", async () => {
  const { request, shell, switched, fire } = await setup();
  await request({ providerID: "opencode-go", id: "kimi-k2.7-code" });
  await shell("npm test", 1);
  await shell("npm test", 1);
  await fire("tool.execute.after", { tool: "shell", agent: "gentle-ai-worker", sessionID: "s1", input: { command: "npm test" }, status: "error", error: { message: "denied" } });
  assert.equal(switched.length, 0, "the permission layer refused it: it never ran");
  await shell("npm test", 0);
  await shell("npm test", 1);
  await shell("npm test", 1);
  assert.equal(switched.length, 0);
});

test("guard: each stalled model is left behind; at the end of the chain the agent is told to stop and report", async () => {
  const { request, shell, switched, routing, noteOf } = await setup({ escalation: { after_failures: 2 } });
  await request({ providerID: "opencode-go", id: "kimi-k2.7-code" });
  for (let i = 0; i < 2; i++) await shell("npm test", 1);
  for (let i = 0; i < 2; i++) await shell("npm test", 1); // now on GPT: the next one is glm
  let last;
  for (let i = 0; i < 2; i++) last = await shell("npm test", 1); // on glm: nothing left
  assert.deepEqual(switched.map((s) => s.model.id), ["gpt-6.1-sol", "glm-5.3-flash"]);
  assert.match(noteOf(last), /Stop changing code\. Report to the human/);
  const exhausted = routing().find((x) => x.event === "escalation.exhausted");
  assert.equal(exhausted.from, "opencode-go/glm-5.3-flash");
  assert.equal(exhausted.to, null);
});

test("guard: observe mode only logs; after_failures 0 switches escalation off", async () => {
  const observe = await setup({ mode: "observe" });
  await observe.request({ providerID: "opencode-go", id: "kimi-k2.7-code" });
  let call;
  for (let i = 0; i < 3; i++) call = await observe.shell("npm test", 1);
  assert.equal(observe.switched.length, 0);
  assert.doesNotMatch(observe.noteOf(call), /AGD_NO_PROGRESS/);
  assert.equal(observe.routing().find((x) => x.event === "escalation")?.observed_only, true);

  const off = await setup({ escalation: { after_failures: 0 } });
  await off.request({ providerID: "opencode-go", id: "kimi-k2.7-code" });
  for (let i = 0; i < 5; i++) await off.shell("npm test", 1);
  assert.equal(off.switched.length, 0);
  assert.ok(!off.routing().some((x) => x.event?.startsWith("escalation")));
});

test("guard: streaks are per session (a subagent's failures do not move its parent)", async () => {
  const { request, shell, switched } = await setup();
  await request({ providerID: "opencode-go", id: "kimi-k2.7-code" }, "parent");
  await request({ providerID: "opencode-go", id: "kimi-k2.7-code" }, "child");
  await shell("npm test", 1, "parent");
  await shell("npm test", 1, "child");
  await shell("npm test", 1, "parent");
  await shell("npm test", 1, "child");
  assert.equal(switched.length, 0);
  await shell("npm test", 1, "child");
  assert.deepEqual(switched.map((s) => s.sessionID), ["child"]);
});

test("routing report: model calls are counted apart from fallbacks and escalations, which are listed", async () => {
  const { renderSummary, summarize } = await import("../../tools/agd/lib/routing.mjs");
  const summary = summarize([
    { ts: "2026-12-01T10:00:00Z", event: "model.request", agent: "w", role: "implementation", model: "opencode-go/kimi", status: "compliant" },
    { ts: "2026-12-01T10:01:00Z", event: "fallback", agent: "w", from: "claude-agent/opus", to: "openai/gpt", reason: "usage limit" },
    { ts: "2026-12-01T10:02:00Z", event: "escalation", agent: "w", from: "opencode-go/kimi", to: "openai/gpt", failures: 3, kind: "ci.verification_command" },
    { ts: "2026-12-01T10:03:00Z", event: "escalation.exhausted", agent: "w", from: "openai/gpt", to: null, failures: 3, kind: "ci.verification_command" },
  ]);
  assert.equal(summary.total, 1);
  assert.equal(summary.compliance, 1);
  const text = renderSummary(summary);
  assert.match(text, /Model changes in sessions .*: 3/);
  assert.match(text, /claude-agent\/opus → openai\/gpt — quota: usage limit/);
  assert.match(text, /opencode-go\/kimi → openai\/gpt — no progress: 3 failing ci.verification_command runs/);
  assert.match(text, /openai\/gpt → nothing left \(agent told to stop and report\)/);
});
