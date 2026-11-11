import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { approveChange, createChange } from "../../tools/agd/lib/changes.mjs";
import { DEFAULT_GOVERNANCE, loadBaseline, loadGovernance } from "../../tools/agd/lib/config.mjs";
import { assessDocumentation, renderAssessment } from "../../tools/agd/lib/docsplan.mjs";
import { evaluateShell } from "../../tools/agd/lib/policy.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { verifyProject } from "../../tools/agd/lib/verify.mjs";

const CLI = path.resolve("tools/agd/agd.mjs");

function project({ bmad = false } = {}) {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-docs-")), "p");
  initProject(root, { bmad });
  const g = (...a) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  g("init", "-q");
  g("config", "user.name", "T");
  g("config", "user.email", "t@example.com");
  const commit = () => {
    g("add", "-A");
    g("commit", "-qm", "x", "--allow-empty");
  };
  commit();
  const write = (rel, text) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  return { root, gov: () => loadGovernance(root), write, commit };
}

const keys = (a, pred) => a.docs.filter(pred).map((d) => d.key).sort();

test("a new project needs only the level 1 essentials", () => {
  const { root, gov } = project();
  const a = assessDocumentation(root, gov());
  assert.equal(a.level, 1);
  assert.deepEqual(a.missing.map((d) => d.key), ["brief", "requirements", "architecture", "decisions"]);
  assert.ok(!a.docs.find((d) => d.key === "readme").required, "README is required once there is code");
  assert.ok(a.upcoming.some((d) => d.key === "nfr"), "next level is previewed");
  assert.match(renderAssessment(a), /nivel 1 \(Esencial\)/);
});

test("risk signals require specific documents without inflating the level", () => {
  const { root, gov, write, commit } = project();
  write("src/api/routes.py", 'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/x")\ndef x(): ...\n');
  write("src/adapters/db.py", "from sqlalchemy.orm import Session\nclass R:\n    def save(self, email, phone_number, national_id): ...\n");
  write("src/core/auth.py", "import jwt\n");
  write("Dockerfile", "FROM python:3.12\n");
  commit();
  const a = assessDocumentation(root, gov());
  assert.equal(a.level, 1);
  const required = keys(a, (d) => d.required);
  for (const k of ["contracts", "data-model", "security", "data-governance", "architecture-rules", "readme", "components"]) assert.ok(required.includes(k), k);
  for (const k of ["threat-model", "runbook", "capacity", "observability", "nfr"]) assert.ok(!required.includes(k), `${k} waits for growth`);
  assert.ok(a.signals.has_pii && a.signals.has_api && a.signals.has_database && a.signals.has_auth && a.signals.has_deployment);
});

test("SOC-style code: IP addresses, RFC mentions and the name José are not personal data or auth", () => {
  const { root, gov, write, commit } = project();
  write("src/core/parse.py", "# José: parse RFC 5424 syslog\ndef parse(ip_address, src_address, rfc): ...\n");
  commit();
  const a = assessDocumentation(root, gov());
  assert.equal(a.signals.has_pii, false);
  assert.equal(a.signals.has_auth, false);
});

test("size raises the level; criticality and explicit levels are honored", () => {
  const { root, gov, write, commit } = project();
  write("src/big.py", Array.from({ length: 3200 }, (_, i) => `v${i} = ${i}`).join("\n"));
  commit();
  const a = assessDocumentation(root, gov());
  assert.equal(a.level, 2);
  assert.match(a.reasons.join(), /líneas de código/);
  assert.ok(keys(a, (d) => d.required).includes("nfr"));
  assert.equal(assessDocumentation(root, { ...gov(), documentation: { ...DEFAULT_GOVERNANCE.documentation, criticality: "high" } }).level, 3);
  assert.equal(assessDocumentation(root, { ...gov(), documentation: { ...DEFAULT_GOVERNANCE.documentation, level: 1 } }).level, 1);
});

test("expected features plan a greenfield project; real content counts as present", () => {
  const { root, gov, write } = project();
  assert.ok(keys(assessDocumentation(root, gov(), { expect: ["has_api", "has_pii"] }), (d) => d.required).includes("data-governance"));
  write("docs/product/vision.md", `# Product vision\n\n## Problem\n${"Analysts drown in duplicated alerts and lose real incidents. ".repeat(8)}\n`);
  writeFileSync(path.join(root, "docs/product/requirements.md"), "# FR\n\n## FR-001: Triage alerts\n- Status: accepted\n");
  const a = assessDocumentation(root, gov());
  assert.ok(a.docs.find((d) => d.key === "brief").present);
  assert.ok(a.docs.find((d) => d.key === "requirements").present);
  assert.ok(!a.docs.find((d) => d.key === "architecture").present, "the seeded template alone does not count");
});

test("approval records the level; growth is reported by verify", () => {
  const { root, gov, write, commit } = project();
  const cr = createChange(root, gov(), { title: "Baseline", type: "structural", scope: ["src/**"], acceptance: [{ ids: ["ADR-0001"], text: "Decisions are recorded as ADRs." }] });
  approveChange(root, gov(), cr.id, { by: "Owner" });
  assert.equal(loadBaseline(root).documentation_level, 1);
  write("src/big.py", Array.from({ length: 3200 }, (_, i) => `v${i} = ${i}`).join("\n"));
  commit();
  const a = assessDocumentation(root, gov());
  assert.ok(a.grew);
  const { report } = verifyProject(root, gov());
  assert.ok(report.warnings.some((w) => w.code === "DOC_LEVEL_UP"));
  assert.ok(report.warnings.some((w) => w.code === "DOC_MISSING"));
  const strict = { ...gov(), documentation: { ...gov().documentation, enforce: "error" } };
  assert.ok(verifyProject(root, strict).report.errors.some((e) => e.code === "DOC_MISSING"));
});

test("agd docs new: templates for design agents; agents may always assess", () => {
  const { root } = project();
  execFileSync("node", [CLI, "docs", "new", "data-model"], { cwd: root });
  assert.match(readFileSync(path.join(root, "docs/architecture/data-model.md"), "utf8"), /# Data model/);
  assert.throws(() => execFileSync("node", [CLI, "docs", "new", "data-model"], { cwd: root, stdio: "pipe" }), /already exists/);
  const gov = DEFAULT_GOVERNANCE;
  assert.equal(evaluateShell(gov, "node .engineering/agd/agd.mjs docs new security", { agent: "gentle-ai-worker" }).effect, "deny");
  assert.equal(evaluateShell(gov, "node .engineering/agd/agd.mjs docs new security", { agent: "agd-architect" }).effect, null);
  assert.equal(evaluateShell(gov, "node .engineering/agd/agd.mjs docs --expect has_api", { agent: "gentle-ai-worker" }).effect, null);
  const json = JSON.parse(execFileSync("node", [CLI, "docs", "--json"], { cwd: root, encoding: "utf8" }));
  assert.equal(json.level, 1);
  assert.equal(json.docs.find((d) => d.key === "data-model").present, false, "an unfilled template is not documentation yet");
});
