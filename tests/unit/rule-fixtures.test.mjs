// Regression fixtures: the mistake that motivated an architecture rule, kept as virtual files in
// .engineering/rule-fixtures/<name>.json. `agd verify --checks` fails when the named rule stops flagging it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PATHS, isNormativePath, loadGovernance, parseGovernance } from "../../tools/agd/lib/config.mjs";
import { isGovernedImplementation } from "../../tools/agd/lib/docsplan.mjs";
import { gardenReport, renderGarden } from "../../tools/agd/lib/garden.mjs";
import { matchAny } from "../../tools/agd/lib/glob.mjs";
import { checkRuleFixtures } from "../../tools/agd/lib/rulefixtures.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";

const CLI = path.resolve("tools/agd/agd.mjs");

const write = (root, rel, text) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const cli = (root, ...args) => {
  const home = mkdtempSync(path.join(os.tmpdir(), "agd-fixtures-home-"));
  return spawnSync(process.execPath, [CLI, ...args, "--cwd", root], { encoding: "utf8", env: { ...process.env, AGD_HOME: home, AGD_STATE_DIR: home } });
};

const RULES = {
  rules: [
    { id: "AR-1", description: "The core never imports adapters", from: ["src/core/**"], forbid_paths: ["src/adapters/**"] },
    { id: "AR-2", description: "The core talks to ports only", from: ["src/core/**"], allow_only_paths: ["src/ports/**"] },
  ],
};

function project(rules = RULES) {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-fixtures-")), "repo");
  initProject(root, { name: "fixtures", owners: ["@owner"] });
  write(root, "docs/architecture/rules.json", JSON.stringify(rules, null, 2));
  return { root, gov: loadGovernance(root) };
}

const fixture = (root, name, value) => write(root, `${PATHS.ruleFixtures}/${name}.json`, typeof value === "string" ? value : JSON.stringify(value, null, 2));
const codes = (r) => r.errors.map((e) => e.code);

test("a fixture the rule flags passes, with a note naming each fixture checked", () => {
  const { root, gov } = project();
  fixture(root, "core-imports-adapter", { rule: "AR-1", files: { "src/core/service.ts": 'import { db } from "../adapters/db";\n' }, expect: "violation", note: "CR-0007: the core imported the database adapter" });
  // Virtual files count as existing: the Python import resolves to a project path only because the fixture has it.
  fixture(root, "core-bridge", { rule: "AR-2", files: { "src/core/a.py": "from adapters.db import x\n", "src/adapters/db.py": "x = 1\n" }, expect: "violation" });
  const r = checkRuleFixtures(root, gov);
  assert.deepEqual(r.errors, []);
  assert.equal(r.checked, 2);
  assert.equal(r.notes[0].code, "RULE_FIXTURES_OK");
  assert.match(r.notes[0].message, /core-imports-adapter \(AR-1\)/);
  assert.match(r.notes[0].message, /core-bridge \(AR-2\)/);
});

test("a loosened rule that no longer flags its fixture fails RULE_FIXTURE_NOT_CAUGHT", () => {
  const loosened = { rules: [{ ...RULES.rules[0], except: ["src/core/service.ts"] }, { ...RULES.rules[1], allow_only_paths: ["src/ports/**", "src/adapters/**"] }] };
  const { root, gov } = project(loosened);
  fixture(root, "core-imports-adapter", { rule: "AR-1", files: { "src/core/service.ts": 'import { db } from "../adapters/db";\n' }, expect: "violation" });
  fixture(root, "core-bridge", { rule: "AR-2", files: { "src/core/a.ts": 'import { db } from "../adapters/db";\n' } });
  const r = checkRuleFixtures(root, gov);
  assert.deepEqual(codes(r), ["RULE_FIXTURE_NOT_CAUGHT", "RULE_FIXTURE_NOT_CAUGHT"]);
  assert.match(r.errors[0].message, /AR-2/);
  assert.equal(r.errors[0].file, `${PATHS.ruleFixtures}/core-bridge.json`);
});

test("an unknown rule id fails RULE_FIXTURE_UNKNOWN_RULE; bad JSON or shape fails RULE_FIXTURE_INVALID", () => {
  const { root, gov } = project();
  fixture(root, "a-unknown", { rule: "AR-9", files: { "src/core/x.ts": 'import "../adapters/y";\n' } });
  fixture(root, "b-json", "{ not json");
  fixture(root, "c-shape", { rule: "AR-1", files: {} });
  fixture(root, "d-expect", { rule: "AR-1", files: { "src/core/x.ts": "" }, expect: "pass" });
  fixture(root, "e-path", { rule: "AR-1", files: { "../outside.ts": 'import "../adapters/y";\n' } });
  write(root, `${PATHS.ruleFixtures}/README.txt`, "not a fixture");
  const r = checkRuleFixtures(root, gov);
  assert.deepEqual(codes(r), ["RULE_FIXTURE_UNKNOWN_RULE", "RULE_FIXTURE_INVALID", "RULE_FIXTURE_INVALID", "RULE_FIXTURE_INVALID", "RULE_FIXTURE_INVALID"]);
  assert.equal(r.checked, 5);
});

test("a fixture saved as UTF-16 (PowerShell 5 redirection) is read", () => {
  const { root, gov } = project();
  const text = JSON.stringify({ rule: "AR-1", files: { "src/core/service.ts": 'import { db } from "../adapters/db";\n' } });
  mkdirSync(path.join(root, PATHS.ruleFixtures), { recursive: true });
  writeFileSync(path.join(root, PATHS.ruleFixtures, "utf16.json"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]));
  assert.deepEqual(checkRuleFixtures(root, gov).errors, []);
});

test("no fixtures directory: nothing to check, no note", () => {
  const { root, gov } = project();
  assert.deepEqual(checkRuleFixtures(root, gov), { errors: [], notes: [], checked: 0 });
});

test("fixtures are neither baseline nor governed code, and stay human-only with a project's own human_only_paths", () => {
  const { gov } = project();
  const rel = `${PATHS.ruleFixtures}/core-imports-adapter.json`;
  assert.equal(isNormativePath(gov, rel), false);
  assert.equal(isGovernedImplementation(gov, rel), false);
  const own = parseGovernance(JSON.stringify({ schema_version: 1, human_only_paths: ["changes/approved/**"] }));
  assert.ok(matchAny(rel, own.human_only_paths));
  assert.equal(isGovernedImplementation(own, rel), false);
});

test("CLI: agd verify --checks fails on a fixture the rule does not catch and passes when it does", () => {
  const { root } = project({ rules: [{ ...RULES.rules[0], forbid_paths: ["src/other/**"] }] });
  fixture(root, "core-imports-adapter", { rule: "AR-1", files: { "src/core/service.ts": 'import { db } from "../adapters/db";\n' } });
  const failed = cli(root, "verify", "--checks");
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stdout, /RULE_FIXTURE_NOT_CAUGHT/);
  write(root, "docs/architecture/rules.json", JSON.stringify(RULES));
  const passed = cli(root, "verify", "--checks");
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.match(passed.stdout, /RULE_FIXTURES_OK/);
});

test("garden suggests a fixture skeleton for an architecture-rule finding and prints it with --fixture", () => {
  const { root, gov } = project({ rules: [{ ...RULES.rules[0], except: ["src/core/legacy.ts"] }] });
  write(root, "docs/architecture/components.json", JSON.stringify({ components: [{ id: "core", paths: ["src/core/**"] }] }));
  const ts = new Date().toISOString();
  const denied = { ts, event: "denied", code: "AGD_ARCHITECTURE_VIOLATION", agent: "agd", tool: "edit", file: "src/core/service.ts", rules: ["AR-1"] };
  write(root, PATHS.governanceLog, `${[denied, denied, denied].map((e) => JSON.stringify(e)).join("\n")}\n`);
  const report = gardenReport(root, gov, { threshold: 1 });
  const f = report.findings.find((x) => x.component === "core");
  assert.equal(f.rung, "architecture rule");
  assert.equal(f.fixture.file, `${PATHS.ruleFixtures}/core-ar-1.json`);
  assert.equal(f.fixture.content.rule, "AR-1");
  assert.equal(f.fixture.content.expect, "violation");
  // The except path is a hole the rule never checks, so it is not offered as a fixture file.
  assert.deepEqual(Object.keys(f.fixture.content.files), ["src/core/service.ts"]);
  assert.match(f.fixture.command, /agd garden --fixture core > \.engineering\/rule-fixtures\/core-ar-1\.json/);
  const text = renderGarden(report);
  assert.match(text, /fixture: agd garden --fixture core/);
  const printed = cli(root, "garden", "--fixture", "core");
  assert.equal(printed.status, 0, printed.stderr);
  assert.deepEqual(JSON.parse(printed.stdout), f.fixture.content);
  const none = cli(root, "garden", "--fixture", "billing");
  assert.notEqual(none.status, 0);
});

test("garden takes the fixture rule from the denials and says an existing rule works instead of proposing a new one", () => {
  // The live check: AR-1 with no except, agent edits denied by it (five reach garden.min_score). The rule id is only in the denials.
  const { root, gov } = project();
  write(root, "docs/architecture/components.json", JSON.stringify({ components: [{ id: "core", paths: ["src/core/**"] }] }));
  const ts = new Date().toISOString();
  const denied = (file, rules) => ({ ts, event: "denied", code: "AGD_ARCHITECTURE_VIOLATION", agent: "agd", tool: "edit", file, rules });
  write(root, PATHS.governanceLog, `${[denied("src/core/a.ts", ["AR-1"]), denied("src/core/b.ts", ["AR-1"]), denied("src/core/a.ts", ["AR-1", "AR-2"]), denied("src/core/b.ts", ["AR-1"]), denied("src/core/a.ts", ["AR-1"])].map((e) => JSON.stringify(e)).join("\n")}\n`);
  const report = gardenReport(root, gov, { threshold: 1 });
  const f = report.findings.find((x) => x.component === "core");
  assert.equal(f.rung, "architecture rule");
  assert.deepEqual(f.evidence.rules, { "AR-1": 5, "AR-2": 1 });
  // The most frequent rule names the fixture (one fixture, one rule).
  assert.equal(f.fixture.content.rule, "AR-1");
  assert.equal(f.fixture.file, `${PATHS.ruleFixtures}/core-ar-1.json`);
  assert.deepEqual(f.rule_working, ["AR-1", "AR-2"]);
  assert.match(f.why, /AR-1, AR-2 stopped every attempt: the rule works/);
  assert.match(f.next, /agd garden --fixture core > \.engineering\/rule-fixtures\/core-ar-1\.json/);
  assert.doesNotMatch(f.next, /change new/);
  assert.match(renderGarden(report), /rules the denials named: AR-1 ×5, AR-2 ×1/);
  const printed = cli(root, "garden", "--fixture", "core");
  assert.equal(printed.status, 0, printed.stderr);
  assert.equal(JSON.parse(printed.stdout).rule, "AR-1");
});

test("garden still proposes a rule when a denial names no rule or a rule rules.json no longer has", () => {
  const { root, gov } = project();
  write(root, "docs/architecture/components.json", JSON.stringify({ components: [{ id: "core", paths: ["src/core/**"] }] }));
  const ts = new Date().toISOString();
  const denied = (rules) => ({ ts, event: "denied", code: "AGD_ARCHITECTURE_VIOLATION", agent: "agd", tool: "edit", file: "src/core/a.ts", ...(rules ? { rules } : {}) });
  write(root, PATHS.governanceLog, `${[denied(["AR-9"]), denied(["AR-9"]), denied(null)].map((e) => JSON.stringify(e)).join("\n")}\n`);
  const f = gardenReport(root, gov, { threshold: 1 }).findings.find((x) => x.component === "core");
  assert.equal(f.rule_working, undefined);
  assert.match(f.next, /change new/);
  assert.equal(f.fixture.content.rule, "<AR-n: the rule the change request adds>");
});
