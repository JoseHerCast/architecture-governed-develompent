import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseJsonc } from "../../tools/agd/lib/util.mjs";
import { configureProject, initProject, upgradeProject, upsertRegion } from "../../tools/agd/lib/scaffold.mjs";
import { verifyProject } from "../../tools/agd/lib/verify.mjs";
import { loadGovernance } from "../../tools/agd/lib/config.mjs";
import { evaluateEdit } from "../../tools/agd/lib/policy.mjs";

const tmp = () => path.join(mkdtempSync(path.join(os.tmpdir(), "agd-scaffold-")), "p");

test("init is idempotent, keeps user files and produces a valid project", () => {
  const root = tmp();
  initProject(root, { name: "demo", owners: ["@me"] });
  writeFileSync(path.join(root, "docs/product/requirements.md"), "# mine\n");
  const second = initProject(root, { name: "demo" });
  assert.ok(!second.actions.some((a) => a.path === "docs/product/requirements.md"), "seeded files are never overwritten");
  assert.equal(readFileSync(path.join(root, "docs/product/requirements.md"), "utf8"), "# mine\n");
  assert.match(readFileSync(path.join(root, ".github/CODEOWNERS"), "utf8"), /\/docs\/product\/ @me/);
  assert.match(readFileSync(path.join(root, ".github/CODEOWNERS"), "utf8"), /^\/docs\/design\/ @me$/m);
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

test("the single agd agent is installed and is OpenCode's default agent", () => {
  const root = tmp();
  initProject(root, {});
  const cfg = parseJsonc(readFileSync(path.join(root, ".opencode/opencode.jsonc"), "utf8"));
  assert.equal(cfg.default_agent, "agd");
  const agent = readFileSync(path.join(root, ".opencode/agents/agd.md"), "utf8");
  assert.match(agent, /^---\n[\s\S]*mode: primary[\s\S]*\n---\n/);
  assert.match(agent, /!agd change design CR-/, "asks the user to open the design window");
  assert.match(agent, /!agd change approve CR-/, "asks the user to approve");
  // OpenCode's native deny on docs/** wins before the guard runs, so agd carries the native allow and the guard
  // opens the baseline to it only while a design window is open.
  assert.match(agent, /resource: "docs\/\*\*"\n    effect: allow/);
  const gov = loadGovernance(root);
  assert.equal(evaluateEdit(gov, "docs/product/business-rules.md", { agent: "agd" }).code, "AGD_NORMATIVE");
  assert.equal(evaluateEdit(gov, "docs/product/business-rules.md", { agent: "agd", designWindow: { cr: "CR-0001", files: [] } }).effect, null);
  const models = JSON.parse(readFileSync(path.join(root, ".engineering/models.json"), "utf8"));
  assert.equal(models.agents.agd, "orchestration");
});

test("Claude Code settings deny agents the human-only design window command", () => {
  const root = tmp();
  initProject(root, {});
  const claude = JSON.parse(readFileSync(path.join(root, ".claude/settings.json"), "utf8"));
  assert.ok(claude.permissions.deny.includes("Bash(node .engineering/agd/agd.mjs change design:*)"));
  assert.ok(claude.permissions.deny.includes("Bash(node .engineering/agd/agd.mjs ci:*)"));
});

test("the AGENTS.md block tells agents to ask for a design window instead of switching agents", async () => {
  const { agentsBlock } = await import("../../tools/agd/lib/scaffold.mjs");
  const block = agentsBlock();
  assert.match(block, /!agd change design CR-/);
  assert.doesNotMatch(block, /hand over to a design agent/);
});
