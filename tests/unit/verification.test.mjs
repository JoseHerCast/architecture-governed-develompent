// The verification lever: the app's control CLI (verification.control_cli), the feature map (one entry per user
// journey, non-normative, maintained by agents), the recipes it adds to the work order, and evidence at close.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_GOVERNANCE, PATHS, isNormativePath, loadGovernance, parseGovernance } from "../../tools/agd/lib/config.mjs";
import { approveChange, changedNormativeFiles, closeChange, createChange, findChange } from "../../tools/agd/lib/changes.mjs";
import { featureMap } from "../../tools/agd/lib/docs.mjs";
import { gardenReport, renderGarden } from "../../tools/agd/lib/garden.mjs";
import { renderPlan } from "../../tools/agd/lib/plan.mjs";
import { evaluateEdit, evaluateShell, protectedFiles } from "../../tools/agd/lib/policy.mjs";
import { initProject, renderOpencodeConfig } from "../../tools/agd/lib/scaffold.mjs";
import { readJsonc, writeJson } from "../../tools/agd/lib/util.mjs";
import { verifyProject } from "../../tools/agd/lib/verify.mjs";

const CLI = path.resolve("tools/agd/agd.mjs");
const PRD = "docs/design/prd/prd.md";
const MAP = "docs/verification/features";
const CODES = ["FEATURE_MAP_MISSING", "FEATURE_MAP_UNKNOWN_JOURNEY", "FEATURE_MAP_INCOMPLETE"];

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
const run = (root, ...args) => execFileSync("node", [CLI, ...args], { cwd: root, encoding: "utf8", stdio: "pipe" });
const write = (root, rel, text) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const criterion = (ids, text) => ({ ids, text });

/** Change the project's governance.json (a human edit) and reload it. */
function setGovernance(root, patch) {
  const file = path.join(root, PATHS.governance);
  const gov = readJsonc(file);
  for (const [k, v] of Object.entries(patch)) gov[k] = { ...(gov[k] ?? {}), ...v };
  writeJson(file, gov);
  return loadGovernance(root);
}

const DRIVING = ["```bash", "node tools/control-app.mjs new-session --json", 'node tools/control-app.mjs send "triage alert 42" --json', "```"].join("\n");
const entry = (id, { drop = null } = {}) =>
  [
    `# ${id}: Analyst triages an alert`,
    "",
    ...[
      ["## Sub-features", "- Queue, detail view."],
      ["## How to get to it", "1. Sign in as an analyst.\n2. Open the alert queue."],
      ["## Driving it with control-app", DRIVING],
      ["## Gotchas", "- The queue refreshes every 5 s; wait-settle first."],
    ]
      .filter(([h]) => !(drop && h.startsWith(drop)))
      .flatMap(([h, body]) => [h, "", body, ""]),
  ].join("\n");

/** Accepted baseline 1.0.0: UJ-1 (accepted), UJ-2 (superseded by UJ-1), FR-1 citing UJ-1, NFR-1. */
function accepted() {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-verification-")), "repo");
  initProject(root, { name: "verification", owners: ["@owner"] });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Tester");
  git(root, "config", "user.email", "t@example.com");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  const gov = loadGovernance(root);
  const cr = createChange(root, gov, {
    title: "Initial baseline",
    type: "structural",
    scope: ["src/**"],
    introduces: ["FR-1", "NFR-1", "UJ-1", "UJ-2"],
    acceptance: [criterion(["FR-1"], "Analysts can triage an alert.")],
  });
  write(
    root,
    PRD,
    [
      "## UJ-1: Analyst triages an alert",
      "- Supersedes: UJ-2",
      "",
      "The analyst opens the queue and triages.",
      "",
      "## UJ-2: Analyst triages by email",
      "- Status: superseded",
      "- Superseded-by: UJ-1",
      "",
      "## Requirements",
      "",
      "#### FR-1: Triage alerts",
      "",
      "Analysts triage alerts (journey UJ-1).",
      "",
      "- **NFR-1**: p95 under 2 s.",
      "",
    ].join("\n"),
  );
  approveChange(root, gov, cr.id, { by: "Owner" });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "baseline 1.0.0");
  return { root, gov };
}

/** An approved feature (CR-0002) with a criterion per path: via its FR (UJ-1), with no journey, and citing UJ-1. */
function approvedFeature(root, gov) {
  const cr = createChange(root, gov, {
    title: "Enrich alerts",
    type: "feature",
    scope: ["src/triage/**"],
    introduces: ["FR-2"],
    acceptance: [criterion(["FR-2"], "An enriched alert shows its source."), criterion(["NFR-1"], "Enrichment adds under 200 ms."), criterion(["UJ-1"], "Triage still works end to end.")],
  });
  write(root, PRD, `${readFileSync(path.join(root, PRD), "utf8")}\n#### FR-2: Enrich alerts\n\nDuring UJ-1, each alert shows its threat-intel source.\n`);
  approveChange(root, gov, cr.id, { by: "Owner" });
  return cr;
}

const codes = (report) => report.warnings.map((w) => w.code).filter((c) => CODES.includes(c));

test("defaults: a verification section, merged through withDefaults, its warnings tolerated", () => {
  assert.deepEqual(DEFAULT_GOVERNANCE.verification, { control_cli: "", feature_map_dir: MAP, require_evidence: false, replay_timeout_seconds: 120, replay_in_ci: true });
  const gov = parseGovernance(JSON.stringify({ schema_version: 1, verification: { control_cli: "node tools/control-app.mjs" } }));
  assert.deepEqual(gov.verification, { control_cli: "node tools/control-app.mjs", feature_map_dir: MAP, require_evidence: false, replay_timeout_seconds: 120, replay_in_ci: true });
  for (const code of CODES) assert.ok(gov.ci.tolerated_warnings.includes(code), code);
  const strict = parseGovernance(JSON.stringify({ schema_version: 1, ci: { strict_warnings: ["FEATURE_MAP_MISSING"] } }));
  assert.ok(!strict.ci.tolerated_warnings.includes("FEATURE_MAP_MISSING"));
  assert.ok(parseGovernance(JSON.stringify({ schema_version: 1 })).runtime.preflight_exempt_paths.includes(`${MAP}/**`), "maintaining the map needs no preflight");
});

test("the feature map is not normative: agents edit it without a design window, the baseline stays closed", () => {
  const { root, gov } = accepted();
  const feature = `${MAP}/UJ-1-triage.md`;
  assert.equal(isNormativePath(gov, feature), false);
  assert.equal(isNormativePath(gov, PRD), true);
  assert.equal(isNormativePath(gov, `${MAP}-old/UJ-1.md`), true, "only the directory itself");

  assert.equal(evaluateEdit(gov, feature, { agent: "agd" }).effect, null);
  assert.equal(evaluateEdit(gov, PRD, { agent: "agd" }).code, "AGD_NORMATIVE");
  assert.equal(evaluateShell(gov, `echo x > ${feature}`, { agent: "agd" }).effect, null);
  assert.equal(evaluateShell(gov, `echo x > docs\\verification\\features\\UJ-1.md`, { agent: "agd" }).effect, null, "Windows separators");
  assert.equal(evaluateShell(gov, `echo x > ${PRD}`, { agent: "agd" }).code, "AGD_SHELL_PROTECTED");
  assert.equal(evaluateShell(gov, `echo x > ${MAP}/../../design/prd/prd.md`, { agent: "agd" }).code, "AGD_SHELL_PROTECTED", "no escape with ..");
  assert.equal(evaluateShell(gov, `echo x > ${feature} && echo y > ${PRD}`, { agent: "agd" }).code, "AGD_SHELL_PROTECTED");

  // An entry names UJ-1 in its heading: it is not a second definition, not a baseline change, not snapshotted.
  write(root, feature, entry("UJ-1"));
  const { report } = verifyProject(root, gov);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(changedNormativeFiles(root, gov), []);
  assert.ok(!protectedFiles(root, gov).has(feature));
  assert.ok(protectedFiles(root, gov).has(PRD));

  // OpenCode's native rules: the baseline denied, the feature map allowed after it.
  const perms = JSON.parse(renderOpencodeConfig(root, gov).replace(/^\/\/.*\n/gm, "")).permissions;
  const deny = perms.findIndex((p) => p.resource === "docs/**" && p.effect === "deny");
  const allow = perms.findIndex((p) => p.resource === `${MAP}/**` && p.effect === "allow" && p.action === "edit");
  assert.ok(deny !== -1 && allow > deny, JSON.stringify(perms));

  // A feature map placed under a human-only path stays human-only.
  const locked = setGovernance(root, { verification: { feature_map_dir: ".engineering/features" } });
  assert.equal(evaluateEdit(locked, ".engineering/features/UJ-1.md", { agent: "agd" }).code, "AGD_HUMAN_ONLY");
  assert.equal(evaluateShell(locked, "echo x > .engineering/features/UJ-1.md", { agent: "agd" }).code, "AGD_SHELL_PROTECTED");
});

test("agd verify: feature map warnings only for projects that use it", () => {
  const { root, gov } = accepted();
  assert.deepEqual(codes(verifyProject(root, gov).report), [], "no map, no control CLI: silent");

  write(root, `${MAP}/README.md`, "# Feature map\n\n- [UJ-1](UJ-1-triage.md)\n");
  let report = verifyProject(root, gov).report;
  assert.deepEqual(codes(report), ["FEATURE_MAP_MISSING"]);
  assert.match(report.warnings.find((w) => w.code === "FEATURE_MAP_MISSING").message, /UJ-1/);
  assert.ok(!report.warnings.some((w) => w.code === "FEATURE_MAP_MISSING" && /UJ-2/.test(w.message)), "superseded journeys need no entry");

  write(root, `${MAP}/UJ-1-triage.md`, entry("UJ-1"));
  assert.deepEqual(codes(verifyProject(root, gov).report), []);

  write(root, `${MAP}/UJ-2-email.md`, entry("UJ-2"));
  write(root, `${MAP}/UJ-9-ghost.md`, `---\njourney: UJ-9\n---\n${entry("UJ-9").replace(/^# UJ-9: /, "# ")}`);
  write(root, `${MAP}/notes.md`, "# Notes\n\nNo journey here.\n");
  write(root, `${MAP}/UJ-1-gaps.md`, entry("UJ-1", { drop: "## Gotchas" }));
  report = verifyProject(root, gov).report;
  const unknown = report.warnings.filter((w) => w.code === "FEATURE_MAP_UNKNOWN_JOURNEY").map((w) => w.message).join("\n");
  assert.match(unknown, /UJ-2/);
  assert.match(unknown, /UJ-9/, "front matter names the journey");
  assert.match(unknown, /notes\.md/);
  const incomplete = report.warnings.filter((w) => w.code === "FEATURE_MAP_INCOMPLETE").map((w) => w.message);
  assert.equal(incomplete.filter((m) => /UJ-1-gaps\.md/.test(m)).length, 1);
  assert.match(incomplete.find((m) => /UJ-1-gaps\.md/.test(m)), /"## Gotchas"/);
  assert.doesNotMatch(incomplete.find((m) => /UJ-1-gaps\.md/.test(m)), /Driving it/);
  assert.ok(!incomplete.some((m) => /UJ-1-triage\.md|UJ-9/.test(m)), "complete entries are not incomplete");
  assert.equal(verifyProject(root, gov, { strict: true }).report.errors.filter((e) => CODES.includes(e.code)).length, 0, "advice, not blockers");

  // A control CLI alone also means the project uses verification.
  const other = accepted();
  const withCli = setGovernance(other.root, { verification: { control_cli: "node tools/control-app.mjs" } });
  assert.deepEqual(codes(verifyProject(other.root, withCli).report), ["FEATURE_MAP_MISSING"]);
});

test("agd plan: each criterion carries the Driving it section of its journeys verbatim, or says there is none", () => {
  const { root, gov } = accepted();
  const cr = approvedFeature(root, gov);
  assert.ok(!renderPlan(root, gov, cr.id).includes("feature map"), "projects that do not use verification see no recipe");

  write(root, `${MAP}/UJ-1-triage.md`, entry("UJ-1"));
  const used = setGovernance(root, { verification: { control_cli: "node tools/control-app.mjs" } });
  const plan = run(root, "plan", cr.id);
  assert.equal(run(root, "plan", cr.id), plan, "same input, same bytes");
  assert.equal(plan, `${renderPlan(root, used, cr.id)}\n`);
  const block = (ac) => plan.slice(plan.indexOf(`### ${cr.id}/${ac}`), plan.indexOf("### ", plan.indexOf(`### ${cr.id}/${ac}`) + 4));
  assert.ok(block("AC-1").includes(`UJ-1: ${MAP}/UJ-1-triage.md`), block("AC-1"));
  assert.ok(block("AC-1").includes(DRIVING), "Driving it, verbatim, through the FR that cites the journey");
  assert.ok(block("AC-3").includes(DRIVING), "a criterion citing the journey directly");
  assert.match(block("AC-2"), /no feature map entry: verify with tests/);
  assert.ok(!block("AC-2").includes(DRIVING));
  const closing = plan.slice(plan.indexOf("## Closing"));
  assert.ok(closing.includes("node tools/control-app.mjs doctor"), closing);
  assert.match(closing, /--evidence "AC-n=/);
});

test("change close: evidence recorded per criterion, required with verification.require_evidence", () => {
  const { root, gov } = accepted();
  const cr = approvedFeature(root, gov);
  const evidence = ["AC-1=node tools/control-app.mjs send triage --json: source shown, ok", "AC-3=tests/triage.test.mjs: 4 passed"];
  assert.throws(() => closeChange(root, gov, cr.id, { by: "Owner", met: ["AC-1", "AC-3"], waived: ["AC-2"], evidence: ["AC-2=skipped: nothing"] }), (e) => e.code === "CR_CRITERIA_INVALID" && /AC-2/.test(e.message));
  assert.throws(() => closeChange(root, gov, cr.id, { by: "Owner", met: ["all"], evidence: ["no id here"] }), { code: "CR_CRITERIA_INVALID" });

  const strict = setGovernance(root, { verification: { require_evidence: true } });
  assert.throws(() => closeChange(root, strict, cr.id, { by: "Owner", met: ["AC-1", "AC-3"], waived: ["AC-2"], evidence: [evidence[0]], reasons: ["AC-2=no load environment"] }), (e) => e.code === "CR_EVIDENCE_MISSING" && /AC-3/.test(e.message) && !/AC-1\b/.test(e.message.split("Missing")[1] ?? ""));
  assert.throws(() => closeChange(root, strict, cr.id, { by: "Owner", met: ["AC-1", "AC-3"], waived: ["AC-2"], evidence }), (e) => e.code === "CR_EVIDENCE_MISSING" && /AC-2/.test(e.message) && /--reason/.test(e.message));
  assert.equal(findChange(root, gov, cr.id).state, "approved", "nothing moved");

  run(root, "change", "close", cr.id, "--by", "Owner", "--met", "AC-1,AC-3", "--waived", "AC-2", "--evidence", evidence[0], "--evidence", evidence[1], "--reason", "no load environment, until Q3");
  const closed = findChange(root, gov, cr.id);
  assert.equal(closed.meta.status, "implemented");
  assert.deepEqual(closed.meta.criteria_evidence, evidence, "commas and colons survive the front matter");
  assert.deepEqual(closed.meta.criteria_waived_reasons, ["AC-2=no load environment, until Q3"]);
});

test("change close: without require_evidence, evidence is optional and recorded when given", () => {
  const { root, gov } = accepted();
  const cr = approvedFeature(root, gov);
  const closed = closeChange(root, gov, cr.id, { by: "Owner", met: ["all"], evidence: ["cr-0002/ac-3=tests/triage.test.mjs: ok"] });
  assert.deepEqual(closed.meta.criteria_evidence, ["AC-3=tests/triage.test.mjs: ok"]);
  assert.equal(closed.meta.criteria_waived_reasons, undefined);

  const other = accepted();
  const plain = approvedFeature(other.root, other.gov);
  const bare = closeChange(other.root, other.gov, plain.id, { by: "Owner", met: ["all"] });
  assert.equal(bare.meta.criteria_evidence, undefined);
});

test("agd garden: one note when criteria close without recorded evidence; the score is unchanged", () => {
  const { root, gov } = accepted();
  const loose = renderGarden(gardenReport(root, gov, {}));
  assert.match(loose, /criteria are closed without recorded evidence/);
  const strict = setGovernance(root, { verification: { require_evidence: true } });
  const report = gardenReport(root, strict, {});
  assert.doesNotMatch(renderGarden(report), /without recorded evidence/);
  assert.deepEqual(report.components, gardenReport(root, gov, {}).components);
});

test("init vendors the engineering-verify skill and /verificar, and creates no feature map", () => {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-verification-init-")), "p");
  initProject(root, {});
  const skill = readFileSync(path.join(root, ".opencode/skills/engineering-verify/SKILL.md"), "utf8");
  assert.match(skill, /^---\nname: engineering-verify\ndescription: "Trigger: [^\n]+"\n/);
  assert.match(skill, /doctor/);
  assert.match(skill, /--dry-run/);
  assert.match(skill, /"control_cli"/);
  const command = readFileSync(path.join(root, ".opencode/commands/verificar.md"), "utf8");
  assert.match(command, /engineering-verify/);
  assert.match(readFileSync(path.join(root, ".opencode/agents/agd.md"), "utf8"), /--evidence/);
  assert.ok(!existsSync(path.join(root, MAP)), "the skill creates the map, not init");
  assert.match(run(root, "help"), /change close[\s\S]*--evidence[\s\S]*--reason/);
});
