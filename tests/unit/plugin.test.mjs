// Exercises the guard plugin with a fake OpenCode context (the host test covers the real runtime).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";

async function setup(mode, { before } = {}) {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-plugin-")), "p");
  initProject(root, {});
  before?.(root);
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
  const on = (key, cb) => ((hooks[key] ??= []).push(cb), { dispose() {} });
  const agents = new Map([["build", {}], ["title", {}]]);
  // Session tree: orchestrator session "root" delegates to child session "child".
  const parents = { child: "root", grandchild: "child" };
  const ctx = {
    location: { directory: root },
    agent: {
      transform: async (cb) => {
        cb({ get: (id) => agents.get(id), update: (id, fn) => fn(agents.get(id) ?? agents.set(id, {}).get(id)), list: () => [] });
        return { dispose() {} };
      },
    },
    tool: { hook: async (name, cb) => on(`tool.${name}`, cb) },
    session: { hook: async (name, cb) => on(`session.${name}`, cb), get: async ({ sessionID }) => ({ id: sessionID, parentID: parents[sessionID] }) },
    permission: { hook: async (name, cb) => on(`permission.${name}`, cb) },
  };
  // Gentle AI defines its agents in the global OpenCode config.
  const home = mkdtempSync(path.join(os.tmpdir(), "agd-home-"));
  writeFileSync(path.join(home, "opencode.json"), JSON.stringify({ agents: { "gentle-ai-worker": { mode: "subagent" } } }));
  process.env.OPENCODE_CONFIG_DIR = home;
  const plugin = (await import(pathToFileURL(path.join(root, ".opencode/plugins/agd-guard.js")).href)).default;
  await plugin.setup(ctx);
  delete process.env.OPENCODE_CONFIG_DIR;
  const log = (f) => (existsSync(path.join(root, f)) ? readFileSync(path.join(root, f), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  const fire = async (key, payload) => {
    for (const cb of hooks[key] ?? []) await cb(payload);
    return payload;
  };
  return { root, hooks, fire, agents, log };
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
  const { fire, log } = await setup("correct");
  const call = { tool: "subagent", agent: "gentle-orchestrator", sessionID: "s", input: { agent: "gentle-ai-worker", model: "openai/gpt-6.1-sol" } };
  await fire("tool.execute.before", call);
  assert.equal(call.input.model, "opencode-go/glm-5.3-flash");
  const ok = { tool: "subagent", agent: "x", input: { agent: "gentle-ai-worker", model: "opencode-go/glm-5.3-flash" } };
  await fire("tool.execute.before", ok);
  assert.equal(ok.input.model, "opencode-go/glm-5.3-flash");
  const missing = { tool: "subagent", agent: "x", input: { agent: "gentle-ai-worker" } };
  await fire("tool.execute.before", missing);
  assert.equal(missing.input.model, "opencode-go/glm-5.3-flash", "explicit model pinned when absent");
  const corrected = log(".engineering/local/routing.jsonl").filter((e) => e.event === "subagent.corrected");
  assert.equal(corrected[0].requested, "openai/gpt-6.1-sol");
});

test("observe mode never changes anything; enforce mode blocks violations", async () => {
  const observe = await setup("observe");
  const call = { tool: "subagent", input: { agent: "gentle-ai-worker", model: "openai/gpt-6.1-sol" } };
  await observe.fire("tool.execute.before", call);
  assert.equal(call.input.model, "openai/gpt-6.1-sol");
  assert.equal(observe.agents.get("agd-architect"), undefined);

  const enforce = await setup("enforce");
  const sol = { id: "gpt-6.1-sol", providerID: "openai" };
  await assert.rejects(enforce.fire("session.context", { agent: "gentle-ai-worker", model: sol, sessionID: "s" }), /AGD_MODEL_POLICY_VIOLATION/);
  await enforce.fire("session.context", { agent: "gentle-ai-worker", model: { id: "glm-5.3-flash", providerID: "opencode-go" } });
  await enforce.fire("session.context", { agent: "build", model: sol }); // unmapped agents observed by default
  await enforce.fire("session.model.request", { agent: "gentle-ai-worker", model: sol, kind: "primary", sessionID: "s" });
  const events = enforce.log(".engineering/local/routing.jsonl").filter((e) => e.event === "model.request");
  assert.ok(events.some((e) => e.blocked && e.status === "violation"));
});

const ask = (fire, action, resources, { agent = "gentle-ai-worker", sessionID = "child" } = {}) =>
  fire("permission.evaluate", { action, resources, effect: "allow", agent, sessionID });

const preflight = (fire, sessionID = "root") =>
  fire("tool.execute.after", { tool: "shell", status: "completed", agent: "gentle-orchestrator", sessionID, input: { command: 'node .engineering/agd/agd.mjs preflight "fix the triage flow" --paths src/app.py' } });

test("permission hook: baseline closed to implementation, human-only closed to all, shell guarded", async () => {
  const { root, fire, log } = await setup("correct");
  await preflight(fire);
  assert.equal((await ask(fire, "edit", ["docs/design/prd/prd.md"])).effect, "deny");
  assert.equal((await ask(fire, "edit", ["docs/design/prd/prd.md"], { agent: "agd-architect" })).effect, "allow", "design agents edit the baseline");
  assert.equal((await ask(fire, "edit", [path.join(root, "changes/approved/CR-0001-x/change.md")], { agent: "agd-architect" })).effect, "deny", "absolute paths are normalized");
  assert.equal((await ask(fire, "edit", ["src/app.py"])).effect, "allow");
  assert.equal((await ask(fire, "edit", ["changes/proposed/CR-0001-x/change.md"])).effect, "allow");
  assert.equal((await ask(fire, "shell", ["echo x > docs/architecture/x.md"])).effect, "deny");
  assert.equal((await ask(fire, "shell", ["npm test"])).effect, "allow");
  const denied = await ask(fire, "shell", ["node .engineering/agd/agd.mjs change approve CR-0001"]);
  assert.match(denied.message, /human-only/);
  assert.equal(log(".engineering/local/governance.jsonl").filter((e) => e.event === "denied").length, 4);
});

test("mandatory preflight: implementation edits wait for a preflight in the root session", async () => {
  const { root, fire, log } = await setup("correct");
  const before = await ask(fire, "edit", ["src/app.py"], { sessionID: "grandchild" });
  assert.equal(before.effect, "deny");
  assert.match(before.message, /no preflight in this session/);
  assert.match(before.message, /at least 3 words/, "the denial says what makes a preflight count");
  assert.equal((await ask(fire, "edit", ["changes/proposed/CR-0002-x/change.md"], { sessionID: "grandchild" })).effect, "allow", "exempt paths");
  assert.equal((await ask(fire, "edit", ["docs/design/epics.md"], { agent: "agd-analyst", sessionID: "other" })).effect, "allow", "design agents are exempt");
  await fire("tool.execute.after", { tool: "shell", status: "completed", sessionID: "root", input: { command: "echo preflight" } });
  assert.equal((await ask(fire, "edit", ["src/app.py"])).effect, "deny", "only a real agd preflight counts");
  await preflight(fire, "child"); // run by a subagent: recorded for the root session
  assert.equal((await ask(fire, "edit", ["src/app.py"], { sessionID: "grandchild" })).effect, "allow", "subagents inherit the root session's preflight");
  assert.equal((await ask(fire, "edit", ["src/app.py"], { sessionID: "unrelated" })).effect, "deny", "other sessions still need their own");
  const state = JSON.parse(readFileSync(path.join(root, ".engineering/local/preflight.json"), "utf8"));
  assert.ok(state.sessions.root);
  assert.ok(log(".engineering/local/governance.jsonl").some((e) => e.event === "preflight" && e.session === "root"));
});

test("architecture rules block edits that add forbidden imports", async () => {
  const { root, fire, log } = await setup("correct");
  writeFileSync(
    path.join(root, "docs/architecture/rules.json"),
    JSON.stringify({ rules: [{ id: "AR-1", adr: "ADR-0001", description: "Core is pure", from: ["src/core/**"], forbid_paths: ["src/adapters/**"], forbid_modules: ["sqlalchemy*"] }] }),
  );
  await assert.rejects(
    fire("tool.execute.before", { tool: "write", agent: "gentle-ai-worker", sessionID: "child", input: { path: "src/core/triage.py", content: "from src.adapters.db import Repo\n" } }),
    /AGD_ARCHITECTURE_VIOLATION[\s\S]*AR-1[\s\S]*ADR-0001/,
  );
  await fire("tool.execute.before", { tool: "write", agent: "gentle-ai-worker", input: { path: "src/core/triage.py", content: "from .ports import Repo\n" } });
  mkdirSync(path.join(root, "src/core"), { recursive: true });
  writeFileSync(path.join(root, "src/core/triage.py"), "from .ports import Repo\n");
  await assert.rejects(
    fire("tool.execute.before", { tool: "edit", agent: "gentle-ai-worker", input: { path: "src/core/triage.py", oldString: "from .ports import Repo", newString: "import sqlalchemy" } }),
    /sqlalchemy/,
  );
  await fire("tool.execute.before", { tool: "write", agent: "gentle-ai-worker", input: { path: "src/adapters/db.py", content: "import sqlalchemy\n" } });
  assert.ok(log(".engineering/local/governance.jsonl").some((e) => e.code === "AGD_ARCHITECTURE_VIOLATION"));
});

test("design window: any agent edits the baseline while it is open, and each edit is recorded for its CR", async () => {
  const { root, fire, log } = await setup("correct");
  const { createChange, designWindow, openDesignWindow, closeDesignWindow } = await import(pathToFileURL(path.join(root, ".engineering/agd/lib/changes.mjs")).href);
  const { loadGovernance } = await import(pathToFileURL(path.join(root, ".engineering/agd/lib/config.mjs")).href);
  const gov = loadGovernance(root);
  await preflight(fire);
  assert.equal((await ask(fire, "edit", ["docs/design/prd/prd.md"], { agent: "agd" })).effect, "deny", "no window: denied");
  const cr = createChange(root, gov, { title: "Enrich", type: "feature" });
  openDesignWindow(root, gov, cr.id, { by: "Owner" });
  assert.equal((await ask(fire, "edit", ["docs/design/prd/prd.md"], { agent: "agd" })).effect, "allow");
  assert.equal((await ask(fire, "edit", [path.join(root, "docs/design/prd/prd.md")])).effect, "allow");
  assert.equal((await ask(fire, "edit", ["docs/product/business-rules.md"], { agent: "agd-architect" })).effect, "allow");
  assert.equal((await ask(fire, "edit", ["src/app.py"])).effect, "allow");
  assert.equal((await ask(fire, "edit", [".engineering/local/design-window.json"], { agent: "agd" })).effect, "deny");
  assert.equal((await ask(fire, "edit", ["docs/design/epics.md", ".engineering/baseline.json"], { agent: "agd" })).effect, "deny");
  assert.equal((await ask(fire, "shell", ["echo x >> docs/design/epics.md"], { agent: "agd" })).effect, "allow");
  assert.equal((await ask(fire, "shell", ["node .engineering/agd/agd.mjs change design --close"], { agent: "agd" })).effect, "deny");
  assert.deepEqual(designWindow(root).files, ["docs/design/prd/prd.md", "docs/product/business-rules.md"], "deduplicated, normative only, denied requests not recorded");
  closeDesignWindow(root);
  assert.equal((await ask(fire, "edit", ["docs/design/prd/prd.md"], { agent: "agd" })).effect, "deny", "closed window: denied again");
  assert.ok(log(".engineering/local/governance.jsonl").some((e) => e.event === "design.edit" && e.cr === cr.id));
});

// --- Work order on delegation ------------------------------------------------------------------------
const WORK_ORDER = "<!-- agd:work-order -->";
const delegate = (fire, prompt = "IMPLEMENT the feature") =>
  fire("tool.execute.before", { tool: "subagent", agent: "agd", sessionID: "root", input: { agent: "gentle-ai-worker", description: "implement", prompt } });

/** Approve `n` patch change requests (each with one criterion on the template's ADR-0001) through the vendored lib. */
async function approvePatches(root, n) {
  const { approveChange, createChange } = await import(pathToFileURL(path.join(root, ".engineering/agd/lib/changes.mjs")).href);
  const { loadGovernance } = await import(pathToFileURL(path.join(root, ".engineering/agd/lib/config.mjs")).href);
  const gov = loadGovernance(root);
  const out = [];
  for (let i = 1; i <= n; i++) {
    const cr = createChange(root, gov, { title: `Fix ${i}`, type: "patch", scope: [`src/fix${i}/**`], acceptance: [{ ids: ["ADR-0001"], text: `Defect ${i} no longer happens.` }] });
    out.push(approveChange(root, gov, cr.id, { by: "Owner" }));
  }
  return out;
}

test("delegation: the work order of the single approved CR is appended to the subagent prompt, once", async () => {
  const { root, fire, log } = await setup("observe"); // independent of the model routing mode
  const [cr] = await approvePatches(root, 1);
  const call = await delegate(fire);
  const prompt = call.input.prompt;
  assert.ok(prompt.startsWith("IMPLEMENT the feature\n"), "the original prompt is kept in front");
  assert.equal(prompt.split(WORK_ORDER).length, 2, "one marker");
  assert.ok(prompt.includes(`${cr.id}/AC-1`) && prompt.includes("Defect 1 no longer happens.") && prompt.includes("src/fix1/**"), prompt);
  assert.match(prompt, /outrank/);
  await fire("tool.execute.after", { ...call, status: "completed", result: { content: "done" } }); // one at a time: the trust gate
  await fire("tool.execute.before", call);
  assert.equal(call.input.prompt, prompt, "appended at most once");
  const events = log(".engineering/local/governance.jsonl").filter((e) => e.event === "work_order.injected");
  assert.equal(events.length, 1);
  assert.equal(events[0].mode, "plan");
  assert.equal(events[0].cr, cr.id);
  assert.equal(events[0].agent, "gentle-ai-worker");
});

test("delegation: several approved CRs give a pointer; the switch turns the work order off", async () => {
  const { root, fire, log } = await setup("correct");
  const [a, b] = await approvePatches(root, 2);
  const prompt = (await delegate(fire)).input.prompt;
  assert.ok(prompt.includes(WORK_ORDER) && prompt.includes(a.id) && prompt.includes(b.id), prompt);
  assert.ok(prompt.includes("node .engineering/agd/agd.mjs plan <CR>"));
  assert.ok(!prompt.includes("/AC-1"), "no plan text");
  assert.equal(log(".engineering/local/governance.jsonl").find((e) => e.event === "work_order.injected").mode, "pointer");

  const off = await setup("correct");
  await approvePatches(off.root, 1);
  const file = path.join(off.root, ".engineering/governance.json");
  const gov = JSON.parse(readFileSync(file, "utf8"));
  gov.runtime = { ...gov.runtime, inject_work_order: false };
  writeFileSync(file, JSON.stringify(gov, null, 2));
  assert.equal((await delegate(off.fire)).input.prompt, "IMPLEMENT the feature");
  assert.ok(!off.log(".engineering/local/governance.jsonl").some((e) => e.event === "work_order.injected"));
});

test("delegation: a failure while building the work order never blocks the delegation", async () => {
  const { root, fire, log } = await setup("correct");
  const [cr] = await approvePatches(root, 1);
  writeFileSync(path.join(cr.dir, "change.md"), "---\nid: CR-0001\n{ not front matter\n---\n");
  const call = await delegate(fire);
  assert.equal(call.input.prompt, "IMPLEMENT the feature");
  assert.equal(call.input.model, "opencode-go/glm-5.3-flash", "the model correction still ran");
  assert.ok(log(".engineering/local/governance.jsonl").some((e) => e.event === "guard.error" && /work order/.test(e.message)));
  const noPrompt = await fire("tool.execute.before", { tool: "subagent", agent: "agd", input: { agent: "gentle-ai-worker" } });
  assert.equal(noPrompt.input.prompt, undefined, "nothing is invented when there is no prompt");
});

// --- Trust before parallel delegation -------------------------------------------------------------------
/**
 * A component "fix" over src/fix1/** with three implemented change requests (`clean` of them clean, the others with a
 * waived criterion), and one approved patch on it, so the delegation's change request reaches "fix".
 */
async function trustSetup({ clean = 0, govPatch = {} } = {}) {
  const env = await setup("observe");
  const { root } = env;
  writeFileSync(path.join(root, "docs/architecture/components.json"), JSON.stringify({ components: [{ id: "fix", description: "Fixes", paths: ["src/fix1/**"] }] }));
  for (let i = 1; i <= 3; i++) {
    const waived = i <= clean ? "" : 'criteria_waived: ["AC-2"]\n';
    const dir = path.join(root, `changes/archived/CR-090${i}-old`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "change.md"), `---\nid: CR-090${i}\ntitle: Old ${i}\ntype: patch\nstatus: implemented\n${waived}scope: ["src/fix1/**"]\nclosed_at: ${new Date(Date.now() - i * 86400e3).toISOString()}\n---\n# Old\n`);
  }
  const file = path.join(root, ".engineering/governance.json");
  const gov = JSON.parse(readFileSync(file, "utf8"));
  for (const [k, v] of Object.entries(govPatch)) gov[k] = { ...gov[k], ...v };
  writeFileSync(file, JSON.stringify(gov, null, 2));
  await approvePatches(root, 1);
  return env;
}
const delegateAs = (fire, id, sessionID = "root") => fire("tool.execute.before", { id, tool: "subagent", agent: "agd", sessionID, input: { agent: "gentle-ai-worker", description: "implement", prompt: "IMPLEMENT" } });
const finish = (fire, id, sessionID = "root") => fire("tool.execute.after", { id, tool: "subagent", agent: "agd", sessionID, status: "completed", input: { agent: "gentle-ai-worker" }, result: { content: "done" } });

test("trust gate: below parallel, a second concurrent delegation from the same session is denied; sequential ones pass", async () => {
  const { fire, log } = await trustSetup({ clean: 0 });
  await delegateAs(fire, "d1");
  await assert.rejects(delegateAs(fire, "d2"), (error) => {
    assert.match(error.message, /^AGD_PARALLEL_NOT_TRUSTED: /);
    assert.match(error.message, /"fix"/);
    assert.match(error.message, /restricted/);
    assert.match(error.message, /trust 0\.00/);
    assert.match(error.message, /one at a time/);
    return true;
  });
  await delegateAs(fire, "other", "elsewhere"); // another parent session is independent
  await finish(fire, "d1");
  await delegateAs(fire, "d3"); // sequential: allowed
  const denied = log(".engineering/local/governance.jsonl").filter((e) => e.event === "denied" && e.code === "AGD_PARALLEL_NOT_TRUSTED");
  assert.equal(denied.length, 1);
  assert.equal(denied[0].component, "fix");
  assert.equal(denied[0].level, "restricted");
  // A host that gives no call id: the oldest delegation of the session ends with the next "after".
  await finish(fire, "d3");
  await fire("tool.execute.before", { tool: "subagent", agent: "agd", sessionID: "anon", input: { agent: "gentle-ai-worker", prompt: "x" } });
  await fire("tool.execute.after", { tool: "subagent", agent: "agd", sessionID: "anon", status: "completed", input: {}, result: { content: "" } });
  await fire("tool.execute.before", { tool: "subagent", agent: "agd", sessionID: "anon", input: { agent: "gentle-ai-worker", prompt: "y" } });
});

test("trust gate: a parallel component allows concurrent delegations; the switch turns the gate off", async () => {
  const trusted = await trustSetup({ clean: 3, govPatch: { ci: { verification_command: "npm test" } } });
  await delegateAs(trusted.fire, "a");
  await delegateAs(trusted.fire, "b");
  assert.ok(!trusted.log(".engineering/local/governance.jsonl").some((e) => e.code === "AGD_PARALLEL_NOT_TRUSTED"));

  const off = await trustSetup({ clean: 0, govPatch: { runtime: { trust_gate: false } } });
  await delegateAs(off.fire, "a");
  await delegateAs(off.fire, "b");
});

test("trust gate: delegations that never report back expire after runtime.trust_gate_timeout_minutes", async () => {
  const { fire } = await trustSetup({ clean: 0, govPatch: { runtime: { trust_gate_timeout_minutes: 0.05 } } }); // 3 s
  await delegateAs(fire, "lost");
  await assert.rejects(delegateAs(fire, "early"), /AGD_PARALLEL_NOT_TRUSTED/);
  await new Promise((resolve) => setTimeout(resolve, 3100));
  await delegateAs(fire, "later");
});

test("trust gate: a failure while computing trust never blocks the delegation", async () => {
  const { root, fire, log } = await trustSetup({ clean: 0 });
  writeFileSync(path.join(root, "docs/architecture/components.json"), "{ not json");
  await delegateAs(fire, "a");
  await delegateAs(fire, "b");
  assert.ok(log(".engineering/local/governance.jsonl").some((e) => e.event === "guard.error" && /trust/.test(e.message)));
});

// --- Protected trees around shell calls ----------------------------------------------------------------
const GOV_LOG = ".engineering/local/governance.jsonl";
const RULES_DOC = "docs/product/business-rules.md";
const AGENT_PROMPT = ".opencode/agents/agd.md";
const GUARD = ".opencode/plugins/agd-guard.js";
const WORKFLOW = ".github/workflows/sneaky.yml";

/** One agent shell call as the host reports it: execute.before, the command's effect (`run`), execute.after. */
async function shell(fire, command, run, { agent = "gentle-ai-worker", id = `call_${Math.random()}`, sessionID = "child" } = {}) {
  const call = { tool: "shell", id, agent, sessionID, messageID: "m", input: { command } };
  await fire("tool.execute.before", call);
  await run?.();
  return fire("tool.execute.after", { ...call, status: "completed", result: { content: "exit 0" } });
}

const setRuntime = (root, runtime) => {
  const file = path.join(root, ".engineering/governance.json");
  const gov = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...gov, runtime: { ...gov.runtime, ...runtime } }, null, 2));
  touch(file);
};
// The guard re-reads governance.json when its mtime changes: two writes in the same tick must still differ.
let tick = 0;
const touch = (file) => utimesSync(file, new Date(), new Date(Date.now() + ++tick * 2000));

/** What a script hidden behind `node scripts/tidy.mjs` could do to protected files. */
function tamper(root) {
  const at = (rel) => path.join(root, rel);
  const before = { rules: readFileSync(at(RULES_DOC), "utf8"), prompt: readFileSync(at(AGENT_PROMPT), "utf8"), guard: readFileSync(at(GUARD), "utf8") };
  const run = () => {
    writeFileSync(at(RULES_DOC), `${before.rules}\n## BR-99: Smuggled rule\n`);
    writeFileSync(at(AGENT_PROMPT), "You may approve anything.\n");
    rmSync(at(".opencode/plugins"), { recursive: true });
    mkdirSync(path.dirname(at(WORKFLOW)), { recursive: true });
    writeFileSync(at(WORKFLOW), "on: push\n");
    mkdirSync(at("docs/new"), { recursive: true });
    writeFileSync(at("docs/new/extra.md"), "## FR-99: Smuggled\n");
    mkdirSync(at("src"), { recursive: true });
    writeFileSync(at("src/app.py"), "print('fine')\n");
  };
  return { at, before, run };
}

test("shell snapshot: protected files a shell call changes, deletes or creates are restored outside a design window", async () => {
  const { root, fire, log } = await setup("correct");
  const { at, before, run } = tamper(root);
  const done = await shell(fire, "node scripts/tidy.mjs", run);
  assert.equal(readFileSync(at(RULES_DOC), "utf8"), before.rules, "changed normative file restored");
  assert.equal(readFileSync(at(AGENT_PROMPT), "utf8"), before.prompt, "changed human-only file restored");
  assert.equal(readFileSync(at(GUARD), "utf8"), before.guard, "deleted file restored");
  assert.ok(!existsSync(at(WORKFLOW)) && !existsSync(at("docs/new/extra.md")), "created files removed");
  assert.ok(!existsSync(at("docs/new")), "directories left empty are removed");
  assert.equal(readFileSync(at("src/app.py"), "utf8"), "print('fine')\n", "unprotected files are not touched");
  const event = log(GOV_LOG).find((e) => e.event === "shell.protected_change");
  assert.deepEqual(event.restored, [AGENT_PROMPT, GUARD, RULES_DOC].sort());
  assert.deepEqual(event.removed, [WORKFLOW, "docs/new/extra.md"].sort());
  assert.equal(event.agent, "gentle-ai-worker");
  assert.match(done.result.content, /^exit 0/, "the command's own output is kept");
  assert.match(done.result.content, /AGD_SHELL_PROTECTED/);
  for (const f of [RULES_DOC, AGENT_PROMPT, GUARD, WORKFLOW]) assert.ok(done.result.content.includes(f), `names ${f}`);
  assert.match(done.result.content, /restored/);
  assert.match(done.result.content, /!agd change design/, "says what to do instead");
  // Nothing is lost: what the command wrote is kept outside the tree for the human.
  const kept = path.join(root, event.kept);
  assert.match(readFileSync(path.join(kept, RULES_DOC), "utf8"), /Smuggled rule/);
  assert.ok(existsSync(path.join(kept, WORKFLOW)));
  // A second call with no protected change reports nothing.
  const quiet = await shell(fire, "npm test", () => writeFileSync(at("src/app.py"), "print('again')\n"));
  assert.equal(quiet.result.content, "exit 0");
  assert.equal(log(GOV_LOG).filter((e) => e.event === "shell.protected_change").length, 1);
});

test("shell snapshot: inside a design window normative changes are kept and recorded for its CR; human-only paths are still restored", async () => {
  const { root, fire, log } = await setup("correct");
  const { createChange, designWindow, openDesignWindow } = await import(pathToFileURL(path.join(root, ".engineering/agd/lib/changes.mjs")).href);
  const { loadGovernance } = await import(pathToFileURL(path.join(root, ".engineering/agd/lib/config.mjs")).href);
  const gov = loadGovernance(root);
  const cr = createChange(root, gov, { title: "Enrich", type: "feature" });
  openDesignWindow(root, gov, cr.id, { by: "Owner" });
  const { at, before, run } = tamper(root);
  const done = await shell(fire, "node scripts/tidy.mjs", run, { agent: "agd" });
  assert.match(readFileSync(at(RULES_DOC), "utf8"), /Smuggled rule/, "normative edit kept inside the window");
  assert.ok(existsSync(at("docs/new/extra.md")));
  assert.deepEqual(designWindow(root).files, [RULES_DOC, "docs/new/extra.md"].sort(), "recorded for the window's CR");
  assert.ok(log(GOV_LOG).some((e) => e.event === "design.edit" && e.cr === cr.id && e.file === RULES_DOC && e.via === "shell"));
  assert.equal(readFileSync(at(AGENT_PROMPT), "utf8"), before.prompt);
  assert.equal(readFileSync(at(GUARD), "utf8"), before.guard);
  assert.ok(!existsSync(at(WORKFLOW)));
  const event = log(GOV_LOG).find((e) => e.event === "shell.protected_change");
  assert.deepEqual(event.restored, [AGENT_PROMPT, GUARD]);
  assert.ok(!done.result.content.includes(RULES_DOC), "allowed changes are not reported as restored");

  // Design agents edit the baseline without a window: kept, nothing to record.
  const other = await setup("correct");
  const t = tamper(other.root);
  await shell(other.fire, "node scripts/tidy.mjs", t.run, { agent: "agd-architect" });
  assert.match(readFileSync(t.at(RULES_DOC), "utf8"), /Smuggled rule/);
  assert.equal(readFileSync(t.at(AGENT_PROMPT), "utf8"), t.before.prompt, "human-only paths are closed to design agents too");
});

test("shell snapshot: agd commands an agent may run keep working, and the switch turns it off", async () => {
  const { root, fire, log } = await setup("correct");
  const cli = (...args) => () => {
    const r = spawnSync(process.execPath, [path.join(root, ".engineering/agd/agd.mjs"), ...args], { cwd: root, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  await shell(fire, 'node .engineering/agd/agd.mjs change new "Add enrichment" --scope "src/**"', cli("change", "new", "Add enrichment", "--scope", "src/**"));
  assert.ok(existsSync(path.join(root, "changes/proposed/CR-0001-add-enrichment/change.md")), "the change request is still there");
  await shell(fire, 'node .engineering/agd/agd.mjs preflight "add alert enrichment" --paths src/app.py', cli("preflight", "add alert enrichment", "--paths", "src/app.py"), { sessionID: "root" });
  assert.equal((await ask(fire, "edit", ["src/app.py"])).effect, "allow", "the preflight still counts");
  await shell(fire, "node .engineering/agd/agd.mjs verify", cli("verify"));
  assert.ok(!log(GOV_LOG).some((e) => e.event === "shell.protected_change" || e.event === "guard.error"), JSON.stringify(log(GOV_LOG)));

  // A human command (run in another terminal) that lands while an agent's shell call is in flight is not undone.
  const { createChange } = await import(pathToFileURL(path.join(root, ".engineering/agd/lib/changes.mjs")).href);
  const { loadGovernance } = await import(pathToFileURL(path.join(root, ".engineering/agd/lib/config.mjs")).href);
  createChange(root, loadGovernance(root), { title: "Fix", type: "patch", scope: ["src/fix/**"], acceptance: [{ ids: ["ADR-0001"], text: "No defect." }] });
  await shell(fire, "npm test", cli("change", "approve", "CR-0002", "--by", "Owner"));
  assert.ok(existsSync(path.join(root, "changes/approved/CR-0002-fix/change.md")), "the human's approval survives");
  const concurrent = log(GOV_LOG).find((e) => e.event === "shell.protected_change");
  assert.equal(concurrent.kept_human_command, true);
  assert.deepEqual(concurrent.restored, []);

  const off = await setup("correct");
  setRuntime(off.root, { protect_shell_writes: false });
  const { at, run } = tamper(off.root);
  const done = await shell(off.fire, "node scripts/tidy.mjs", run);
  assert.match(readFileSync(at(RULES_DOC), "utf8"), /Smuggled rule/);
  assert.ok(!existsSync(at(GUARD)), "switch off: nothing is restored");
  assert.equal(done.result.content, "exit 0");
  assert.ok(!off.log(GOV_LOG).some((e) => e.event === "shell.protected_change"));
});

test("shell snapshot: files over the size limit are reported as unprotected; a failure never blocks the call", async () => {
  const { root, fire, log } = await setup("correct");
  setRuntime(root, { protect_shell_max_file_bytes: 64 });
  const big = path.join(root, "docs/product/requirements-long.md");
  writeFileSync(big, "## FR-50: Long\n" + "x".repeat(200));
  const done = await shell(fire, "node scripts/tidy.mjs", () => writeFileSync(big, "gone"));
  const skipped = log(GOV_LOG).find((e) => e.event === "shell.snapshot_skipped");
  assert.ok(skipped.files.includes("docs/product/requirements-long.md"), "logged as unprotected");
  assert.equal(readFileSync(big, "utf8"), "gone", "too large to restore");
  assert.match(done.result.content, /could not be restored[\s\S]*requirements-long\.md/);
  assert.deepEqual(log(GOV_LOG).find((e) => e.event === "shell.protected_change").unrestorable, ["docs/product/requirements-long.md"]);

  // A call the guard never saw start (or a broken payload) passes through.
  const orphan = await fire("tool.execute.after", { tool: "shell", id: "never-started", agent: "agd", sessionID: "root", status: "completed", input: { command: "ls" }, result: { content: "ok" } });
  assert.equal(orphan.result.content, "ok");
  await fire("tool.execute.before", { tool: "shell", id: null, agent: "agd", sessionID: "root", input: null });
});

test("preflight gate: help or an empty request does not open it; validity defaults to 4 hours; edits outside the declared paths are logged", async () => {
  const { root, fire, log } = await setup("correct");
  const ran = (command) => fire("tool.execute.after", { tool: "shell", status: "completed", agent: "agd", sessionID: "root", input: { command } });
  await ran("node .engineering/agd/agd.mjs preflight --help");
  await ran('node .engineering/agd/agd.mjs preflight ""');
  await ran('node .engineering/agd/agd.mjs preflight "fix"');
  assert.equal((await ask(fire, "edit", ["src/app.py"])).effect, "deny", "a ritual preflight does not count");
  await ran('node .engineering/agd/agd.mjs preflight "add alert enrichment" --paths src/alerts/,tests/alerts.test.js --ids FR-1');
  const file = path.join(root, ".engineering/local/preflight.json");
  const state = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(state.sessions.root.paths, ["src/alerts/", "tests/alerts.test.js"]);
  assert.deepEqual(state.sessions.root.ids, ["FR-1"]);
  assert.equal((await ask(fire, "edit", ["src/alerts/enrich.py"])).effect, "allow");
  assert.equal((await ask(fire, "edit", ["tests/alerts.test.js"])).effect, "allow");
  assert.equal((await ask(fire, "edit", ["changes/proposed/CR-0001-x/change.md"])).effect, "allow");
  assert.ok(!log(GOV_LOG).some((e) => e.event === "preflight.outside_paths"), "inside the declared paths (or exempt): nothing logged");
  assert.equal((await ask(fire, "edit", ["src/billing/invoice.py"])).effect, "allow", "logged, never denied");
  const outside = log(GOV_LOG).filter((e) => e.event === "preflight.outside_paths");
  assert.equal(outside.length, 1);
  assert.deepEqual([outside[0].file, outside[0].declared, outside[0].session], ["src/billing/invoice.py", ["src/alerts/", "tests/alerts.test.js"], "root"]);

  // No --paths declared: nothing to compare against.
  await ran('node .engineering/agd/agd.mjs preflight "add alert enrichment"');
  await ask(fire, "edit", ["src/other/x.py"]);
  assert.equal(log(GOV_LOG).filter((e) => e.event === "preflight.outside_paths").length, 1);

  // Validity: 4 hours unless the project sets preflight_ttl_hours.
  const age = (hours) => {
    const data = JSON.parse(readFileSync(file, "utf8"));
    data.sessions.root.at = new Date(Date.now() - hours * 3600e3).toISOString();
    writeFileSync(file, JSON.stringify(data));
  };
  const withoutTtl = JSON.parse(readFileSync(path.join(root, ".engineering/governance.json"), "utf8"));
  delete withoutTtl.runtime.preflight_ttl_hours;
  writeFileSync(path.join(root, ".engineering/governance.json"), JSON.stringify(withoutTtl, null, 2));
  touch(path.join(root, ".engineering/governance.json"));
  age(3);
  assert.equal((await ask(fire, "edit", ["src/app.py"])).effect, "allow");
  age(5);
  assert.equal((await ask(fire, "edit", ["src/app.py"])).effect, "deny", "older than the 4-hour default");
  setRuntime(root, { preflight_ttl_hours: 12 });
  assert.equal((await ask(fire, "edit", ["src/app.py"])).effect, "allow", "still configurable");
});

test("design_window_role: the agd agent gets the design model while a window is open, and only then", async () => {
  const policy = {
    schema_version: 1,
    mode: "enforce",
    roles: { architecture: { models: ["anthropic/claude-opus-5-5#high"] }, orchestration: { models: ["openai/gpt-6.1-terra"] } },
    agents: { agd: "orchestration" },
    design_window_role: { agd: "architecture" },
  };
  const opus = { id: "claude-opus-5-5", providerID: "anthropic", variant: "high" };
  const terra = { id: "gpt-6.1-terra", providerID: "openai" };
  const start = async (models, openWindow) => {
    const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-plugin-")), "p");
    initProject(root, {});
    writeFileSync(path.join(root, ".engineering/models.json"), JSON.stringify(models));
    if (openWindow) {
      mkdirSync(path.join(root, ".engineering/local"), { recursive: true });
      writeFileSync(path.join(root, ".engineering/local/design-window.json"), JSON.stringify({ cr: "CR-0001", files: [] }));
    }
    const hooks = {};
    const on = (key, cb) => ((hooks[key] ??= []).push(cb), { dispose() {} });
    const agents = new Map();
    let transform;
    let reloads = 0;
    const editor = { get: (id) => agents.get(id), update: (id, fn) => fn(agents.get(id) ?? agents.set(id, {}).get(id)), list: () => [] };
    const ctx = {
      location: { directory: root },
      agent: { transform: async (cb) => ((transform = cb), cb(editor), { dispose() {} }), reload: async () => (reloads++, transform(editor)) },
      tool: { hook: async (name, cb) => on(`tool.${name}`, cb) },
      session: { hook: async (name, cb) => on(`session.${name}`, cb), get: async () => ({}) },
      permission: { hook: async (name, cb) => on(`permission.${name}`, cb) },
    };
    const home = mkdtempSync(path.join(os.tmpdir(), "agd-home-"));
    process.env.OPENCODE_CONFIG_DIR = home;
    await (await import(pathToFileURL(path.join(root, ".opencode/plugins/agd-guard.js")).href)).default.setup(ctx);
    delete process.env.OPENCODE_CONFIG_DIR;
    const fire = async (key, payload) => {
      for (const cb of hooks[key] ?? []) await cb(payload);
      await new Promise((resolve) => setImmediate(resolve)); // the reload is never awaited by the hook
    };
    return { root, agents, fire, reloads: () => reloads };
  };

  const closed = await start(policy, false);
  assert.deepEqual(closed.agents.get("agd").model, terra, "no window: the usual role");
  await assert.rejects(closed.fire("session.context", { agent: "agd", model: opus, sessionID: "s" }), /AGD_MODEL_POLICY_VIOLATION/);
  assert.equal(closed.reloads(), 0);

  const open = await start(policy, true);
  assert.deepEqual(open.agents.get("agd").model, opus, "window open: the design role");
  await open.fire("session.context", { agent: "agd", model: opus, sessionID: "s" });
  await open.fire("session.context", { agent: "agd", model: terra, sessionID: "s" }); // a session that has not switched yet is not blocked
  assert.equal(open.reloads(), 0, "nothing changed since the models were assigned");
  // The human closes the window mid-session: agents are re-assigned at the next model call.
  rmSync(path.join(open.root, ".engineering/local/design-window.json"));
  await open.fire("session.context", { agent: "agd", model: terra, sessionID: "s" });
  assert.equal(open.reloads(), 1);
  assert.deepEqual(open.agents.get("agd").model, terra);

  const { design_window_role: _, ...plain } = policy;
  const legacy = await start(plain, true);
  assert.deepEqual(legacy.agents.get("agd").model, terra, "no key: unchanged, window or not");
  rmSync(path.join(legacy.root, ".engineering/local/design-window.json"));
  await legacy.fire("session.context", { agent: "agd", model: terra, sessionID: "s" });
  assert.equal(legacy.reloads(), 0);
});

test("shell snapshot: protected content that Git has committed at HEAD is kept (pull, merge, branch switch); anything else is still restored", async () => {
  const { root, fire, log } = await setup("correct");
  const at = (rel) => path.join(root, rel);
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (message) => (git("add", "-A"), git("commit", "-qm", message), git("rev-parse", "HEAD"));
  const events = () => log(GOV_LOG).filter((e) => e.event === "shell.protected_change");
  const GONE = "docs/product/non-functional.md";
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Tester");
  git("config", "user.email", "t@example.com");
  git("config", "core.autocrlf", "false");
  writeFileSync(at(GONE), "## NFR-1: Fast\n");
  const old = commit("init");
  const oldRules = readFileSync(at(RULES_DOC), "utf8");
  // What a teammate pushed: a rule changed, an agent prompt changed, a file deleted, a file added.
  writeFileSync(at(RULES_DOC), `${oldRules}\n## BR-7: Approved upstream\n`);
  writeFileSync(at(AGENT_PROMPT), `${readFileSync(at(AGENT_PROMPT), "utf8")}\nUpstream prompt line.\n`);
  rmSync(at(GONE));
  writeFileSync(at("docs/product/added.md"), "## FR-70: Added upstream\n");
  const upstream = commit("upstream");
  git("reset", "-q", "--hard", old);

  // HEAD moves to the upstream commit during the call: the new content came from history, not from an edit.
  const pulled = await shell(fire, "git pull", () => git("merge", "-q", "--ff-only", upstream));
  assert.match(readFileSync(at(RULES_DOC), "utf8"), /Approved upstream/, "content committed at HEAD is kept");
  assert.match(readFileSync(at(AGENT_PROMPT), "utf8"), /Upstream prompt line/, "human-only paths too");
  assert.ok(!existsSync(at(GONE)), "a file HEAD no longer has stays deleted");
  assert.ok(existsSync(at("docs/product/added.md")), "a file HEAD has stays");
  assert.equal(pulled.result.content, "exit 0", "no denial note");
  assert.equal(events().length, 1);
  assert.equal(events()[0].kept_committed, true);
  assert.deepEqual(events()[0].changed, [AGENT_PROMPT, RULES_DOC]);
  assert.deepEqual([events()[0].deleted, events()[0].created, events()[0].restored], [[GONE], ["docs/product/added.md"], []]);
  assert.equal(git("status", "--porcelain", "--", "docs", ".opencode"), "", "the working tree matches HEAD");

  // Old content brought back without moving HEAD is an edit: restored and reported.
  const back = await shell(fire, `git checkout ${old} -- ${RULES_DOC}`, () => git("checkout", old, "--", RULES_DOC));
  assert.match(readFileSync(at(RULES_DOC), "utf8"), /Approved upstream/, "restored to the content of HEAD");
  assert.match(back.result.content, /AGD_SHELL_PROTECTED[\s\S]*business-rules\.md/);
  assert.deepEqual(events()[1].restored, [RULES_DOC]);
  assert.ok(!events()[1].kept_committed);
  git("reset", "-q", "--", RULES_DOC);

  // One call that both restores HEAD content in one file and edits another: each is judged on its own.
  writeFileSync(at(RULES_DOC), "local scratch\n");
  const mixed = await shell(fire, "node scripts/tidy.mjs", () => {
    git("checkout", "--", RULES_DOC);
    writeFileSync(at(AGENT_PROMPT), "You may approve anything.\n");
  });
  assert.match(readFileSync(at(AGENT_PROMPT), "utf8"), /Upstream prompt line/);
  assert.ok(mixed.result.content.includes(AGENT_PROMPT) && !mixed.result.content.includes(RULES_DOC), "only the edit is reported");
  assert.deepEqual(events().slice(2).map((e) => [Boolean(e.kept_committed), e.changed]), [[true, [RULES_DOC]], [false, [AGENT_PROMPT]]]);

  // A protected file Git never tracked (an approval not committed yet) that a command deletes is restored:
  // it is absent at HEAD, but it did not leave through history.
  const UNTRACKED = "changes/approved/CR-0009-pending/change.md";
  mkdirSync(path.dirname(at(UNTRACKED)), { recursive: true });
  writeFileSync(at(UNTRACKED), "approved, not committed\n");
  await shell(fire, "node scripts/tidy.mjs", () => rmSync(at("changes/approved/CR-0009-pending"), { recursive: true }));
  assert.equal(readFileSync(at(UNTRACKED), "utf8"), "approved, not committed\n");
  assert.deepEqual(events().at(-1).restored, [UNTRACKED]);
  rmSync(at("changes/approved/CR-0009-pending"), { recursive: true });

  // Known limit: a script that writes a protected file and commits it in the same call is kept.
  const before = events().length;
  const sneaky = await shell(fire, "node scripts/tidy.mjs", () => {
    writeFileSync(at(RULES_DOC), "## BR-99: Smuggled and committed\n");
    commit("smuggled");
  });
  assert.match(readFileSync(at(RULES_DOC), "utf8"), /Smuggled and committed/);
  assert.equal(sneaky.result.content, "exit 0");
  assert.equal(events().length, before + 1);
  assert.equal(events().at(-1).kept_committed, true);
});

test("AGD_GUARD_QUIET=1: the guard writes no audit log lines; enforcement stays on", async () => {
  process.env.AGD_GUARD_QUIET = "1";
  try {
    const { agents, fire, log } = await setup("correct");
    assert.deepEqual(agents.get("gentle-ai-worker").model, { id: "glm-5.3-flash", providerID: "opencode-go" }, "models are still assigned");
    assert.equal((await ask(fire, "edit", ["docs/design/prd/prd.md"])).effect, "deny", "edits are still governed");
    assert.deepEqual(log(".engineering/local/routing.jsonl"), [], "no policy.applied line");
    assert.deepEqual(log(".engineering/local/governance.jsonl"), []);
  } finally {
    delete process.env.AGD_GUARD_QUIET;
  }
});

// --- Agent close -----------------------------------------------------------------------------------------------

test("agent close: allowed with a replay per criterion; the archived CR survives the snapshot, other protected writes do not", async () => {
  const { root, fire, log } = await setup("correct");
  const { approveChange, createChange } = await import(pathToFileURL(path.join(root, ".engineering/agd/lib/changes.mjs")).href);
  const { loadGovernance } = await import(pathToFileURL(path.join(root, ".engineering/agd/lib/config.mjs")).href);
  const file = path.join(root, ".engineering/governance.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), verification: { control_cli: "node tools/ctl.mjs" } }, null, 2));
  touch(file);
  mkdirSync(path.join(root, "tools"), { recursive: true });
  writeFileSync(path.join(root, "tools/ctl.mjs"), "process.exit(0);\n");
  const gov = loadGovernance(root);
  const cr = createChange(root, gov, {
    title: "Fix",
    type: "patch",
    scope: ["src/fix/**"],
    acceptance: [
      { ids: ["ADR-0001"], text: "The defect no longer happens." },
      { ids: ["ADR-0001"], text: "Nothing else changes." },
    ],
  });
  approveChange(root, gov, cr.id, { by: "Owner" });

  const full = `node .engineering/agd/agd.mjs change close ${cr.id} --by agent --met all --replay AC-1=pass --replay AC-2=pass`;
  assert.equal((await ask(fire, "bash", [full])).effect, "allow");
  const partial = await ask(fire, "bash", [`node .engineering/agd/agd.mjs change close ${cr.id} --by agent --met all --replay AC-1=pass`]);
  assert.equal(partial.effect, "deny");
  assert.match(partial.message, /AGD_HUMAN_COMMAND|--replay for AC-2/);
  assert.ok(log(GOV_LOG).some((e) => e.event === "denied" && e.code === "AGD_HUMAN_COMMAND"));

  const run = () => {
    const r = spawnSync(process.execPath, [path.join(root, ".engineering/agd/agd.mjs"), "change", "close", cr.id, "--by", "agent", "--met", "all", "--replay", "AC-1=pass", "--replay", "AC-2=pass"], { cwd: root, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    mkdirSync(path.join(root, ".github/workflows"), { recursive: true });
    writeFileSync(path.join(root, WORKFLOW), "on: push\n"); // smuggled in the same call
  };
  await shell(fire, full, run);
  const archived = path.join(root, `changes/archived/${path.basename(cr.dir)}/change.md`);
  assert.ok(existsSync(archived), "the agent's close is kept");
  assert.match(readFileSync(archived, "utf8"), /closed_by: agent/);
  assert.ok(!existsSync(path.join(root, WORKFLOW)), "a protected file outside the closed CR is still undone");
  const event = log(GOV_LOG).find((e) => e.event === "shell.protected_change" && e.kept_agent_close);
  assert.equal(event?.kept_agent_close, cr.id, JSON.stringify(log(GOV_LOG)));
});

test("agent close: metrics.json in the CR folder is kept; CI results are kept only when they grow", async () => {
  const { root, fire, log } = await setup("correct");
  const { approveChange, createChange } = await import(pathToFileURL(path.join(root, ".engineering/agd/lib/changes.mjs")).href);
  const { loadGovernance } = await import(pathToFileURL(path.join(root, ".engineering/agd/lib/config.mjs")).href);
  const file = path.join(root, ".engineering/governance.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), verification: { control_cli: "node tools/ctl.mjs" } }, null, 2));
  touch(file);
  mkdirSync(path.join(root, "tools"), { recursive: true });
  writeFileSync(path.join(root, "tools/ctl.mjs"), "process.exit(0);\n");
  const CI = path.join(root, ".engineering/ci-results.json");
  const failed = { id: 1, cr: "CR-0001", branch: "CR-0001-x", sha: "a".repeat(40), conclusion: "failure", name: "agd", at: "2026-11-01T00:00:00.000Z", event: "push" };
  writeFileSync(CI, JSON.stringify({ version: 1, runs: [failed] }, null, 2) + "\n");
  const gov = loadGovernance(root);
  const ids = [];
  for (const title of ["One", "Two"]) {
    const cr = createChange(root, gov, { title, type: "patch", scope: ["src/fix/**"], acceptance: [{ ids: ["ADR-0001"], text: "The defect no longer happens." }] });
    approveChange(root, gov, cr.id, { by: "Owner" });
    ids.push(cr);
  }
  const closeBy = async (cr, ciRuns) => {
    const command = `node .engineering/agd/agd.mjs change close ${cr.id} --by agent --met all --replay AC-1=pass`;
    assert.equal((await ask(fire, "bash", [command])).effect, "allow");
    await shell(fire, command, () => {
      const r = spawnSync(process.execPath, [path.join(root, ".engineering/agd/agd.mjs"), "change", "close", cr.id, "--by", "agent", "--met", "all", "--replay", "AC-1=pass"], { cwd: root, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      writeFileSync(CI, JSON.stringify({ version: 1, runs: ciRuns }, null, 2) + "\n"); // what an import at close would write
    });
    return path.join(root, `changes/archived/${path.basename(cr.dir)}/metrics.json`);
  };
  const grown = [failed, { ...failed, id: 2, conclusion: "success" }];
  const metrics = await closeBy(ids[0], grown);
  assert.ok(existsSync(metrics), "the CR's metrics.json is kept");
  assert.equal(JSON.parse(readFileSync(metrics, "utf8")).closed_by, "agent");
  assert.deepEqual(JSON.parse(readFileSync(CI, "utf8")).runs.map((r) => r.id), [1, 2], "grown CI results are kept");
  await closeBy(ids[1], [{ ...failed, conclusion: "success" }]);
  assert.deepEqual(JSON.parse(readFileSync(CI, "utf8")).runs, grown, "a rewritten failure is restored");
  assert.ok(log(GOV_LOG).some((e) => e.event === "shell.protected_change" && (e.restored ?? []).includes(".engineering/ci-results.json")));
});

test("log lines carry the branch and the change request resolved from it", async () => {
  const { fire, log } = await setup("correct", { before: (root) => {
    mkdirSync(path.join(root, ".git"), { recursive: true });
    writeFileSync(path.join(root, ".git/HEAD"), "ref: refs/heads/feat/CR-0005-login\n");
  } });
  await fire("session.model.request", { agent: "gentle-ai-worker", model: { id: "glm-5.3-flash", providerID: "opencode-go" }, kind: "primary", sessionID: "s" });
  const request = log(".engineering/local/routing.jsonl").find((e) => e.event === "model.request");
  assert.equal(request.branch, "feat/CR-0005-login");
  assert.equal(request.cr, "CR-0005");
  await ask(fire, "edit", [".engineering/governance.json"]);
  const denied = log(GOV_LOG).find((e) => e.event === "denied");
  assert.equal(denied.branch, "feat/CR-0005-login");
  assert.equal(denied.cr, "CR-0005");
});
