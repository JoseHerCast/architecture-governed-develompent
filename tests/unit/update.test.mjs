import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { evaluateShell } from "../../tools/agd/lib/policy.mjs";
import { DEFAULT_GOVERNANCE } from "../../tools/agd/lib/config.mjs";
import { applyPlan, bumpStackVersion, parseChecksums, pickLatest, planUpdate, rollbackLock, writeLock } from "../../tools/agd/lib/update.mjs";

const stack = JSON.parse(readFileSync(new URL("../../stack.lock.json", import.meta.url), "utf8"));
const sha = (c) => c.repeat(64);

const fake = {
  npmLatest: (pkg) => ({ "@opencode/cli": "2.3.0", "bmad-method": "6.12.4", "@langfuse/opencode-observability-plugin": "1.0.0" })[pkg],
  npmVersions: (pkg) => ({ "@opencode/cli": ["2.2.5", "2.3.0"], "@opencode/plugin": ["2.2.5", "2.3.0"], "@langfuse/opencode-observability-plugin": ["0.7.0", "1.0.0"] })[pkg] ?? [],
  gitTags: (repo) => (repo.endsWith("engram") ? ["v3.6.2", "v3.7.0", "v3.8.0-rc.1"] : ["v4.3.1", "v5.0.0"]),
  checksums: (repo, v) =>
    repo.endsWith("engram")
      ? ["darwin_amd64", "darwin_arm64", "linux_amd64", "linux_arm64"].map((k, i) => `${sha(String(i))}  engram_${v}_${k}.tar.gz`).concat([`${sha("a")}  engram_${v}_windows_amd64.zip`, `${sha("b")}  engram_${v}_windows_arm64.zip`, `${sha("c")}  checksums.sig`]).join("\n")
      : "",
};

test("version helpers", () => {
  assert.equal(pickLatest(["v1.2.0", "v1.10.0", "v1.9.9", "v2.0.0-rc.1", "nightly"]), "1.10.0");
  assert.equal(bumpStackVersion("2026.11.1", "2026-11-20"), "2026.11.2");
  assert.equal(bumpStackVersion("2026.11.4", "2026-12-01"), "2026.12.1");
  const sums = parseChecksums(`${sha("1")}  tool_1.0.0_linux_amd64.tar.gz\n${sha("2")} *tool_1.0.0_windows_amd64.zip\nnoise`, "tool_{version}_{os}_{arch}.{ext}", "1.0.0");
  assert.deepEqual(sums, { linux_amd64: sha("1"), windows_amd64: sha("2") });
});

test("plan: newer stable versions, lockstep SDK, majors blocked unless allowed", () => {
  const { changes } = planUpdate(stack, {}, fake);
  const by = Object.fromEntries(changes.map((c) => [c.name, c]));
  assert.equal(by.opencode.to, "2.3.0");
  assert.equal(by["opencode-plugin-sdk"].to, "2.3.0", "SDK moves with OpenCode");
  assert.equal(by.engram.to, "3.7.0", "prereleases ignored");
  assert.ok(by["gentle-ai"].blocked && by["gentle-ai"].major);
  assert.ok(by["bmad-method"].upToDate);
  assert.ok(by["langfuse-plugin"].blocked, "0.x → 1.x is a major change");
  const allowed = planUpdate(stack, { components: ["gentle-ai"], allowMajor: true }, fake);
  assert.equal(allowed.changes[0].blocked, false);
  assert.throws(() => planUpdate(stack, { components: ["node"] }, fake), /not updatable/);
  assert.throws(() => planUpdate(stack, { to: "1.0.0" }, fake), /exactly one component/);
});

test("apply: fetch checksums for releases, verify npm versions, keep blocked items", () => {
  const plan = planUpdate(stack, { components: ["engram", "opencode", "gentle-ai"] }, fake);
  const { next, applied } = applyPlan(stack, plan, fake, { today: "2026-11-20" });
  assert.deepEqual(applied.map((a) => a.name).sort(), ["engram", "opencode", "opencode-plugin-sdk"]);
  assert.equal(next.components.engram.version, "3.7.0");
  assert.equal(next.components.engram.sha256.linux_amd64, sha("2"));
  assert.equal(next.components.engram.sha256.windows_arm64, sha("b"));
  assert.equal(next.components["gentle-ai"].version, stack.components["gentle-ai"].version);
  assert.equal(next.stack_version, bumpStackVersion(stack.stack_version, "2026-11-20"));
  assert.equal(stack.components.engram.version, "3.6.2", "input not mutated");

  const noSdk = { ...fake, npmVersions: (pkg) => (pkg === "@opencode/plugin" ? ["2.2.5"] : fake.npmVersions(pkg)) };
  assert.throws(() => applyPlan(stack, planUpdate(stack, { components: ["opencode"] }, noSdk), noSdk), /@opencode\/plugin@2.3.0 is not published/);
  const lostPlatform = { ...fake, checksums: (r, v) => fake.checksums(r, v).split("\n").filter((l) => !l.includes("darwin_arm64")).join("\n") };
  assert.throws(() => applyPlan(stack, planUpdate(stack, { components: ["engram"] }, lostPlatform), lostPlatform), /no longer publishes assets for: darwin_arm64/);
});

test("lock write keeps the previous lock and rollback swaps them", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agd-lock-"));
  const file = path.join(dir, "stack.lock.json");
  writeFileSync(file, JSON.stringify(stack));
  const { next } = applyPlan(stack, planUpdate(stack, { components: ["engram"] }, fake), fake);
  writeLock(file, next);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).components.engram.version, "3.7.0");
  const restored = rollbackLock(file);
  assert.equal(restored.components.engram.version, "3.6.2");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).components.engram.version, "3.6.2");
  assert.equal(rollbackLock(file).components.engram.version, "3.7.0", "rollback of a rollback re-applies");
});

test("agents cannot update or install; BMAD import/status are allowed", () => {
  const deny = (c) => assert.equal(evaluateShell(DEFAULT_GOVERNANCE, c).effect, "deny", c);
  const allow = (c) => assert.equal(evaluateShell(DEFAULT_GOVERNANCE, c).effect, null, c);
  deny("agd update --all-projects");
  deny("agd install --setup-gentle-ai");
  deny("node .engineering/agd/agd.mjs bmad install --force");
  deny("node .engineering/agd/agd.mjs bmad prune");
  allow("node .engineering/agd/agd.mjs bmad import CR-0001");
  allow("node .engineering/agd/agd.mjs bmad status");
});
