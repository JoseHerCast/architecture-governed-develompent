import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { DEFAULT_GOVERNANCE, PATHS, loadModels } from "../../tools/agd/lib/config.mjs";
import { cooldownUntil, parseGoUsage, providerStatus, readLimits, recordCooldown, recordLimits } from "../../tools/agd/lib/limits.mjs";
import { classifyRoute, evaluateShell } from "../../tools/agd/lib/policy.mjs";
import { buildChain, chainFor, checkProfiles, nextAvailable, pickAvailable, resolveProfile, seedProfiles } from "../../tools/agd/lib/profiles.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { readJsonc } from "../../tools/agd/lib/util.mjs";

const tui = await import(pathToFileURL(path.resolve("harness/opencode/tui/agd-models/tui.js")).href);
const TEMPLATE = readJsonc(path.resolve("template/.engineering/models.json"));
const NOW = Date.parse("2026-11-05T12:00:00Z");
const entry = { claude: ["claude-agent/opus#high"], gpt: ["openai/sol#high"], go: ["opencode-go/kimi", "opencode-go/glm"] };

test("chains: primary family first, then Claude → GPT, always ending in OpenCode Go", () => {
  assert.deepEqual(buildChain(entry, "claude"), ["claude-agent/opus#high", "openai/sol#high", "opencode-go/kimi", "opencode-go/glm"]);
  assert.deepEqual(buildChain(entry, "gpt"), ["openai/sol#high", "claude-agent/opus#high", "opencode-go/kimi", "opencode-go/glm"]);
  assert.deepEqual(buildChain(entry, "go"), ["opencode-go/kimi", "claude-agent/opus#high", "openai/sol#high", "opencode-go/glm"], "Go first: its second model is the cushion");
  assert.deepEqual(buildChain({ gpt: ["openai/a"], go: ["opencode-go/b"] }, "claude"), ["openai/a", "opencode-go/b"], "a missing family is skipped");
});

test("the template: three profiles, every chain ends in OpenCode Go, and the TUI builds the same chains", () => {
  assert.deepEqual(Object.keys(TEMPLATE.profiles), ["equilibrado", "ahorra-claude", "ahorra-gpt"]);
  assert.deepEqual(checkProfiles(TEMPLATE), []);
  for (const name of Object.keys(TEMPLATE.profiles)) {
    const resolved = resolveProfile({ ...TEMPLATE, profile: name });
    assert.equal(resolved.active_profile, name);
    for (const role of Object.keys(TEMPLATE.catalog)) {
      const chain = resolved.roles[role].models;
      assert.match(chain.at(-1), /^opencode-go\//, `${name}/${role} ends in Go`);
      assert.deepEqual(tui.profileChain(TEMPLATE, role, name).chain, chain, `TUI chain ${name}/${role}`);
    }
  }
  const eq = resolveProfile(TEMPLATE);
  assert.match(eq.roles.architecture.models[0], /^claude-agent\//);
  assert.match(eq.roles.implementation.models[0], /^opencode-go\//);
  assert.match(resolveProfile({ ...TEMPLATE, profile: "ahorra-claude" }).roles.architecture.models[0], /^openai\//);
  // Every link of the chain is an allowed model for the role (enforce accepts a fallback).
  const route = classifyRoute(eq, { agent: "agd-architect", model: { providerID: "opencode-go", id: "glm-5.3-flash" } });
  assert.equal(route.status, "compliant");
});

test("checkProfiles reports misplaced models, unknown profiles and a chain that does not end in Go", () => {
  const bad = { ...TEMPLATE, profile: "nope", catalog: { r: { claude: ["openai/x"], go: ["opencode-go/only"] } }, profiles: { p: { primary: { r: "go" } } } };
  const msgs = checkProfiles(bad).map((p) => `${p.level}: ${p.message}`);
  assert.ok(msgs.some((m) => /error: profile "nope" does not exist/.test(m)));
  assert.ok(msgs.some((m) => /error: catalog\.r\.claude: openai\/x belongs to gpt/.test(m)));
  assert.ok(msgs.some((m) => /warn: profile p: the last fallback of r is openai\/x.*add a second go model/.test(m)), msgs.join("\n"));
});

test("availability: quota pauses and full windows skip a provider; the cushion is used when all are out", () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-prof-")), "limits.json");
  recordLimits("claude-agent", { windows: { five_hour: { used: 0.99, resets_at: new Date(NOW + 3600e3).toISOString() } }, discovered: {} }, { file, now: NOW });
  recordLimits("openai", { windows: { weekly: { used: 0.4, resets_at: new Date(NOW + 86400e3).toISOString() } }, discovered: {} }, { file, now: NOW });
  let data = readLimits(file);
  assert.deepEqual(providerStatus(data, "claude-agent", { now: NOW }), { available: false, reason: "five_hour 99%", until: new Date(NOW + 3600e3).toISOString() });
  assert.equal(providerStatus(data, "claude-agent", { now: NOW + 7200e3 }).available, true, "available again after its reset");
  assert.equal(providerStatus(data, "openai", { now: NOW }).available, true);

  recordCooldown("openai", cooldownUntil(data, "openai", 600000, NOW), "usage limit", { file, now: NOW });
  data = readLimits(file);
  assert.equal(providerStatus(data, "openai", { now: NOW + 1000 }).available, false);
  assert.equal(providerStatus(data, "openai", { now: NOW + 601000 }).available, true);
  assert.equal(cooldownUntil(data, "claude-agent", undefined, NOW), NOW + 3600e3, "without retry-after: the reset of its full window");
  assert.equal(cooldownUntil({}, "x", undefined, NOW), NOW + 3600e3, "default: one hour");

  const chain = buildChain(entry, "claude");
  const avail = (p) => providerStatus(data, p, { now: NOW + 1000 }).available;
  assert.equal(pickAvailable(chain, avail), "opencode-go/kimi", "Claude full and GPT paused → Go");
  assert.equal(pickAvailable(chain, () => false), "opencode-go/glm", "nothing available → the cushion");
  assert.equal(nextAvailable(chain, (r) => r === "claude-agent/opus#high", () => true), "openai/sol#high");
  assert.equal(nextAvailable(chain, (r) => r === "opencode-go/glm", () => false), null, "already on the cushion");
  const resolved = resolveProfile({ ...TEMPLATE, agents: { "agd-architect": "architecture" } });
  assert.equal(chainFor(resolved, "agd-architect").role, "architecture");
  assert.equal(chainFor(resolved, "build").role, "orchestration", "agents without a role use fallback.default_role");
});

test("OpenCode Go meters (OpenCode's usage API) become limits windows, in the CLI and in the TUI", () => {
  // percent is always 0-100 (OpenCode Go reports integers): 1 means 1 %, never a full bar.
  const go = { rolling: { percent: 42, limited: false, resetsAt: NOW + 3600e3 }, weekly: { percent: 1, limited: false, resetsAt: (NOW + 86400e3) / 1000 }, monthly: { percent: 97, limited: true, resetsAt: NOW + 9 * 86400e3 } };
  const parsed = parseGoUsage(go, NOW).windows;
  assert.deepEqual([parsed.five_hour.used, parsed.weekly.used, parsed.monthly.used, parsed.monthly.limited], [0.42, 0.01, 1, true]);
  assert.equal(parsed.weekly.resets_at, new Date(NOW + 86400e3).toISOString());
  assert.deepEqual(tui.goWindows(go, NOW), parsed, "the TUI parses them the same way");
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-go-")), "agd", "limits.json");
  assert.ok(tui.recordGoWindows(file, parsed, NOW));
  assert.equal(providerStatus(readLimits(file), "opencode-go", { now: NOW }).available, false, "a limited Go month makes Go unavailable");
  const lines = tui.limitLines(readLimits(file), NOW, "ahorra-claude").map((l) => l.text);
  assert.equal(lines[0], "Límites · perfil ahorra-claude");
  assert.ok(lines.some((l) => /^ {2}mes /.test(l)), "monthly window shown");
});

test("agd models profile switches the active profile; profiles init keeps an older policy's models", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agd-profcli-"));
  initProject(dir, { name: "p", bmad: false });
  const cli = path.join(path.resolve("tools/agd/agd.mjs"));
  const run = (...a) => spawnSync(process.execPath, [cli, ...a], { cwd: dir, encoding: "utf8" });
  assert.match(run("models", "profile").stdout, /● equilibrado/);
  assert.equal(run("models", "profile", "ahorra-claude").status, 0);
  assert.equal(loadModels(dir).active_profile, "ahorra-claude");
  assert.notEqual(run("models", "profile", "nope").status, 0);

  // An older models.json without profiles: init seeds them, keeping its own models as catalog entries.
  const old = { schema_version: 1, mode: "correct", roles: { architecture: { models: ["claude-agent/my-opus#high", "openai/my-sol"] } }, agents: { "agd-architect": "architecture" } };
  writeFileSync(path.join(dir, PATHS.models), JSON.stringify(old));
  assert.equal(run("models", "profiles", "init").status, 0);
  const seeded = loadModels(dir, { raw: true });
  assert.deepEqual(seeded.catalog.architecture.claude, ["claude-agent/my-opus#high"]);
  assert.deepEqual(seeded.catalog.architecture.gpt, ["openai/my-sol"]);
  assert.deepEqual(seeded.catalog.architecture.go, TEMPLATE.catalog.architecture.go, "missing family from the template");
  assert.ok(readFileSync(path.join(dir, `${PATHS.models}.bak`), "utf8").includes("my-opus"));
  assert.equal(seedProfiles(seeded, TEMPLATE).added, false, "idempotent");

  const w = { agent: "gentle-ai-worker" };
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, "agd models profile", w).effect, null, "agents may list profiles");
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, "agd models profile ahorra-gpt", w).effect, "deny", "only a human switches");
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, "agd models profiles init", w).effect, "deny");
});
