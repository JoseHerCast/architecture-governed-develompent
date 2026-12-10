// Pending decisions at session start: the guard adds the block of `agd metrics --pending` to the agd agent's system
// prompt, computed once per HEAD and day in a child process with a time budget, cached, and frozen per session.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { PATHS } from "../../tools/agd/lib/config.mjs";
import { SESSION_DECISIONS_AGENT, sessionDecisionsKey } from "../../tools/agd/lib/report.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { readJsonc, writeJson } from "../../tools/agd/lib/util.mjs";

const BLOCK = ["agd: pending decisions for the human (agd metrics; tell the human one line each, never act on them alone):", "- AR-1: no change after 30 days: consider removing it"];

async function setup({ cache, runtime } = {}) {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-decisions-")), "p");
  initProject(root, {});
  if (runtime) {
    const file = path.join(root, PATHS.governance);
    const gov = readJsonc(file);
    writeJson(file, { ...gov, runtime: { ...gov.runtime, ...runtime } });
  }
  // Not a Git repository: HEAD is unknown, so the key is "none@<day>".
  if (cache) writeJson(path.join(root, PATHS.sessionDecisions), { key: sessionDecisionsKey(null, new Date()), lines: cache });
  const hooks = {};
  const on = (key, cb) => ((hooks[key] ??= []).push(cb), { dispose() {} });
  const ctx = {
    location: { directory: root },
    agent: { transform: async (cb) => (cb({ get: () => undefined, update: () => {}, list: () => [] }), { dispose() {} }) },
    tool: { hook: async (name, cb) => on(`tool.${name}`, cb) },
    session: { hook: async (name, cb) => on(`session.${name}`, cb), get: async ({ sessionID }) => ({ id: sessionID }) },
    permission: { hook: async (name, cb) => on(`permission.${name}`, cb) },
  };
  const plugin = (await import(pathToFileURL(path.join(root, ".opencode/plugins/agd-guard.js")).href)).default;
  await plugin.setup(ctx);
  // The guard unrefs the `agd metrics --pending` child so it never delays OpenCode's exit; OpenCode's server keeps
  // the event loop alive meanwhile. A bare test process has nothing else alive: without this handle, Node exits
  // before the killed child reports back and the awaited hook never settles.
  const request = async (agent, sessionID = "s1") => {
    const alive = setInterval(() => {}, 1000);
    try {
      const call = { agent, sessionID, model: { providerID: "x", id: "y" }, system: [{ text: "AGENT PROMPT", metadata: { kept: true } }], messages: [] };
      for (const cb of hooks["session.context"] ?? []) await cb(call);
      return call;
    } finally {
      clearInterval(alive);
    }
  };
  const log = () => {
    const f = path.join(root, PATHS.governanceLog);
    return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  };
  return { root, request, log };
}

test("session decisions: the cached block reaches the agd agent's system prompt, the same text on every request", async () => {
  const { request, log } = await setup({ cache: BLOCK });
  const first = await request(SESSION_DECISIONS_AGENT);
  assert.equal(first.system.length, 2);
  assert.equal(first.system[0].text, "AGENT PROMPT", "the agent's own prompt is untouched");
  assert.equal(first.system[1].text, BLOCK.join("\n"));
  assert.equal(first.system[1].metadata, undefined, "the added part does not copy the instructions' metadata");
  const second = await request(SESSION_DECISIONS_AGENT);
  assert.equal(second.system[1].text, BLOCK.join("\n"), "rebuilt prompts get the same block (prompt cache friendly)");
  assert.equal(log().filter((e) => e.event === "decisions.shown").length, 1, "recorded once per session");
  const other = await request("build");
  assert.equal(other.system.length, 1, "only the agd agent gets it");
});

test("session decisions: nothing to decide adds nothing", async () => {
  const { request, log } = await setup({ cache: [] });
  const call = await request(SESSION_DECISIONS_AGENT);
  assert.equal(call.system.length, 1);
  assert.ok(!log().some((e) => e.event === "decisions.shown"));
});

test("session decisions: without a cache the guard runs agd metrics --pending once and caches the result", async () => {
  const { root, request } = await setup();
  const call = await request(SESSION_DECISIONS_AGENT);
  assert.equal(call.system.length, 1, "a new project has nothing to decide");
  const cached = JSON.parse(readFileSync(path.join(root, PATHS.sessionDecisions), "utf8"));
  assert.deepEqual(cached, { key: sessionDecisionsKey(null, new Date()), lines: [] });
});

test("session decisions: over the time budget the session starts without the block, and the failure is logged", async () => {
  const { root, request, log } = await setup({ runtime: { session_decisions_budget_ms: 1 } });
  const call = await request(SESSION_DECISIONS_AGENT);
  assert.equal(call.system.length, 1);
  assert.ok(!existsSync(path.join(root, PATHS.sessionDecisions)), "a failure is not cached");
  assert.ok(log().some((e) => e.event === "guard.error" && /pending decisions/.test(e.message)));
});

test("session decisions: runtime.session_decisions false switches it off", async () => {
  const { request } = await setup({ cache: BLOCK, runtime: { session_decisions: false } });
  const call = await request(SESSION_DECISIONS_AGENT);
  assert.equal(call.system.length, 1);
});

test("session decisions: the cache key changes with HEAD and with the day", () => {
  const day = new Date("2026-11-17T08:00:00Z");
  assert.equal(sessionDecisionsKey("abc", day), "abc@2026-11-17");
  assert.equal(sessionDecisionsKey(null, day), "none@2026-11-17");
  assert.notEqual(sessionDecisionsKey("abc", new Date("2026-11-18T08:00:00Z")), sessionDecisionsKey("abc", day));
});
