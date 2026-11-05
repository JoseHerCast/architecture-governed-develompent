// Exercises the guard plugin with a fake OpenCode context (the host test covers the real runtime).
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";

async function setup(mode) {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-plugin-")), "p");
  initProject(root, {});
  writeFileSync(
    path.join(root, ".engineering/models.json"),
    JSON.stringify({
      schema_version: 1,
      mode,
      roles: { architecture: { models: ["anthropic/claude-opus-5-5#high"] }, implementation: { models: ["opencode-go/glm-5.3-flash"] } },
      agents: { "agd-architect": "architecture", "gentle-ai-worker": "implementation", "not-installed": "implementation" },
      auxiliary_models: { title: "opencode-go/glm-5.3-flash" },
    }),
  );
  const hooks = {};
  const agents = new Map([["build", {}], ["title", {}]]);
  const ctx = {
    location: { directory: root },
    agent: {
      transform: async (cb) => {
        cb({ get: (id) => agents.get(id), update: (id, fn) => fn(agents.get(id) ?? agents.set(id, {}).get(id)), list: () => [] });
        return { dispose() {} };
      },
    },
    tool: { hook: async (name, cb) => ((hooks[`tool.${name}`] = cb), { dispose() {} }) },
    session: { hook: async (name, cb) => ((hooks[`session.${name}`] = cb), { dispose() {} }) },
    permission: { hook: async (name, cb) => ((hooks[`permission.${name}`] = cb), { dispose() {} }) },
  };
  // Gentle AI defines its agents in the global OpenCode config.
  const home = mkdtempSync(path.join(os.tmpdir(), "agd-home-"));
  writeFileSync(path.join(home, "opencode.json"), JSON.stringify({ agents: { "gentle-ai-worker": { mode: "subagent" } } }));
  process.env.OPENCODE_CONFIG_DIR = home;
  const plugin = (await import(pathToFileURL(path.join(root, ".opencode/plugins/agd-guard.js")).href)).default;
  await plugin.setup(ctx);
  delete process.env.OPENCODE_CONFIG_DIR;
  const log = (f) => (existsSync(path.join(root, f)) ? readFileSync(path.join(root, f), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  return { root, hooks, agents, log };
}

test("transform assigns role models only to agents that exist", async () => {
  const { agents, log } = await setup("correct");
  assert.deepEqual(agents.get("agd-architect").model, { id: "claude-opus-5-5", providerID: "anthropic", variant: "high" });
  assert.deepEqual(agents.get("gentle-ai-worker").model, { id: "glm-5.3-flash", providerID: "opencode-go" });
  assert.deepEqual(agents.get("title").model, { id: "glm-5.3-flash", providerID: "opencode-go" });
  assert.ok(!agents.has("not-installed"), "no phantom agents");
  const applied = log(".engineering/local/routing.jsonl").find((e) => e.event === "policy.applied");
  assert.deepEqual(applied.missing, ["not-installed"]);
});

test("subagent model overrides are corrected; compliant ones are kept", async () => {
  const { hooks, log } = await setup("correct");
  const call = { tool: "subagent", agent: "gentle-orchestrator", sessionID: "s", input: { agent: "gentle-ai-worker", model: "openai/gpt-6.1-sol" } };
  await hooks["tool.execute.before"](call);
  assert.equal(call.input.model, "opencode-go/glm-5.3-flash");
  const ok = { tool: "subagent", agent: "x", input: { agent: "gentle-ai-worker", model: "opencode-go/glm-5.3-flash" } };
  await hooks["tool.execute.before"](ok);
  assert.equal(ok.input.model, "opencode-go/glm-5.3-flash");
  const missing = { tool: "subagent", agent: "x", input: { agent: "gentle-ai-worker" } };
  await hooks["tool.execute.before"](missing);
  assert.equal(missing.input.model, "opencode-go/glm-5.3-flash", "explicit model pinned when absent");
  const corrected = log(".engineering/local/routing.jsonl").filter((e) => e.event === "subagent.corrected");
  assert.equal(corrected[0].requested, "openai/gpt-6.1-sol");
});

test("observe mode never changes anything; enforce mode blocks violations", async () => {
  const observe = await setup("observe");
  const call = { tool: "subagent", input: { agent: "gentle-ai-worker", model: "openai/gpt-6.1-sol" } };
  await observe.hooks["tool.execute.before"](call);
  assert.equal(call.input.model, "openai/gpt-6.1-sol");
  assert.equal(observe.agents.get("agd-architect"), undefined);

  const enforce = await setup("enforce");
  const sol = { id: "gpt-6.1-sol", providerID: "openai" };
  assert.throws(() => enforce.hooks["session.context"]({ agent: "gentle-ai-worker", model: sol, sessionID: "s" }), /AGD_MODEL_POLICY_VIOLATION/);
  assert.doesNotThrow(() => enforce.hooks["session.context"]({ agent: "gentle-ai-worker", model: { id: "glm-5.3-flash", providerID: "opencode-go" } }));
  assert.doesNotThrow(() => enforce.hooks["session.context"]({ agent: "build", model: sol }), "unmapped agents observed by default");
  enforce.hooks["session.model.request"]({ agent: "gentle-ai-worker", model: sol, kind: "primary", sessionID: "s" });
  const events = enforce.log(".engineering/local/routing.jsonl").filter((e) => e.event === "model.request");
  assert.ok(events.some((e) => e.blocked && e.status === "violation"));
});

test("permission hook denies normative and human-only edits and shell writes", async () => {
  const { root, hooks, log } = await setup("correct");
  const ask = (action, resources) => {
    const req = { action, resources, effect: "allow", agent: "gentle-ai-worker", sessionID: "s" };
    hooks["permission.evaluate"](req);
    return req;
  };
  assert.equal(ask("edit", ["docs/product/requirements.md"]).effect, "deny");
  assert.equal(ask("edit", [path.join(root, "changes/approved/CR-0001-x/change.md")]).effect, "deny", "absolute paths are normalized");
  assert.equal(ask("edit", ["src/app.py"]).effect, "allow");
  assert.equal(ask("edit", ["changes/proposed/CR-0001-x/drafts/docs/product/requirements.md"]).effect, "allow");
  assert.equal(ask("shell", ["echo x > docs/architecture/x.md"]).effect, "deny");
  assert.equal(ask("shell", ["npm test"]).effect, "allow");
  const denied = ask("shell", ["node .engineering/agd/agd.mjs change approve CR-0001"]);
  assert.match(denied.message, /human-only command/);
  assert.equal(log(".engineering/local/governance.jsonl").length, 4);
});
