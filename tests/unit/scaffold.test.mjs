import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseJsonc } from "../../tools/agd/lib/util.mjs";
import { configureProject, initProject, upgradeProject, upsertRegion } from "../../tools/agd/lib/scaffold.mjs";
import { verifyProject } from "../../tools/agd/lib/verify.mjs";
import { loadGovernance } from "../../tools/agd/lib/config.mjs";

const tmp = () => path.join(mkdtempSync(path.join(os.tmpdir(), "agd-scaffold-")), "p");

test("init is idempotent, keeps user files and produces a valid project", () => {
  const root = tmp();
  initProject(root, { name: "demo", owners: ["@me"] });
  writeFileSync(path.join(root, "docs/product/requirements.md"), "# mine\n");
  const second = initProject(root, { name: "demo" });
  assert.ok(!second.actions.some((a) => a.path === "docs/product/requirements.md"), "seeded files are never overwritten");
  assert.equal(readFileSync(path.join(root, "docs/product/requirements.md"), "utf8"), "# mine\n");
  assert.match(readFileSync(path.join(root, ".github/CODEOWNERS"), "utf8"), /\/docs\/product\/ @me/);
  assert.match(readFileSync(path.join(root, ".gitignore"), "utf8"), /\.engineering\/local\//);
  const { report } = verifyProject(root, loadGovernance(root));
  assert.deepEqual(report.errors, []);
});

test("upgrade skips locally modified managed files unless forced", () => {
  const root = tmp();
  initProject(root, {});
  const skill = path.join(root, ".opencode/skills/engineering-preflight/SKILL.md");
  writeFileSync(skill, "customized\n");
  const { actions } = upgradeProject(root);
  assert.ok(actions.some((a) => a.kind === "skipped-modified" && a.path === ".opencode/skills/engineering-preflight/SKILL.md"));
  assert.equal(readFileSync(skill, "utf8"), "customized\n");
  upgradeProject(root, { force: true });
  assert.notEqual(readFileSync(skill, "utf8"), "customized\n");
});

test("generated OpenCode config denies protected paths and merges extras", () => {
  const root = tmp();
  initProject(root, {});
  writeFileSync(path.join(root, ".engineering/opencode.extra.json"), JSON.stringify({ plugins: ["@langfuse/opencode-observability-plugin@0.7.0"], permissions: [{ action: "shell", resource: "rm -rf*", effect: "deny" }] }));
  configureProject(root);
  const cfg = parseJsonc(readFileSync(path.join(root, ".opencode/opencode.jsonc"), "utf8"));
  assert.deepEqual(cfg.instructions, [".engineering/policy/engineering-policy.md"]);
  assert.ok(cfg.permissions.some((p) => p.action === "shell"), "extra permissions appended");
  assert.deepEqual(cfg.plugins, ["@langfuse/opencode-observability-plugin@0.7.0"]);
  assert.ok(cfg.permissions.some((p) => p.resource === "docs/**" && p.effect === "deny"), "baseline closed to agents by default");
  const claude = JSON.parse(readFileSync(path.join(root, ".claude/settings.json"), "utf8"));
  assert.ok(claude.permissions.deny.includes("Edit(changes/approved/**)"));
  assert.ok(!claude.permissions.deny.some((d) => d.includes("docs/")), "Claude Code design sessions may edit the baseline");
});

test("AGENTS.md region is replaced in place, user content preserved", () => {
  const once = upsertRegion("# My rules\n\nKeep tabs.\n", "<!-- agd:begin x -->\nA\n<!-- agd:end -->");
  const twice = upsertRegion(once.replace("Keep tabs.", "Keep spaces."), "<!-- agd:begin x -->\nB\n<!-- agd:end -->");
  assert.match(twice, /Keep spaces\./);
  assert.match(twice, /\nB\n/);
  assert.doesNotMatch(twice, /\nA\n/);
  assert.equal(twice.match(/agd:begin/g).length, 1);
});

test("design agents get a native allow for the baseline; seeding follows BMAD mode", () => {
  const root = tmp();
  initProject(root, {});
  const architect = readFileSync(path.join(root, ".opencode/agents/agd-architect.md"), "utf8");
  assert.match(architect, /resource: "docs\/\*\*"\n    effect: allow/);
  assert.doesNotMatch(readFileSync(path.join(root, ".opencode/agents/agd-reviewer.md"), "utf8"), /resource: "docs\/\*\*"/);
  assert.ok(!existsSync(path.join(root, "docs/product/requirements.md")), "with BMAD the PRD is the requirements source");
  assert.ok(existsSync(path.join(root, "docs/design/README.md")));
  const plain = tmp();
  initProject(plain, { bmad: false });
  assert.ok(existsSync(path.join(plain, "docs/product/requirements.md")));
  assert.ok(!existsSync(path.join(plain, "docs/design")));
  assert.equal(loadGovernance(plain).bmad.enabled, false);
});

test("agd init refuses to govern the harness clone itself unless --in-harness", async () => {
  const { initProject: init } = await import("../../tools/agd/lib/scaffold.mjs");
  assert.throws(() => init(path.resolve("."), { name: "x" }), /harness clone/);
  assert.throws(() => init(path.resolve("tests"), { name: "x" }), /harness clone/);
});
