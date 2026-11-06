// End-to-end change-request lifecycle and the CI change-control gate on a real git repository.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadBaseline, loadGovernance } from "../../tools/agd/lib/config.mjs";
import { approveChange, closeChange, createChange, draftAdr, draftFile, listChanges, promoteChange, rejectChange } from "../../tools/agd/lib/changes.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { verifyDiff, verifyProject } from "../../tools/agd/lib/verify.mjs";

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function project() {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-life-")), "repo");
  initProject(root, { name: "life", owners: ["@owner"] });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Tester");
  git(root, "config", "user.email", "t@example.com");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  return { root, gov: loadGovernance(root) };
}

const validate = (root, gov) => () => verifyProject(root, gov).report.errors.map((e) => `${e.code}: ${e.message}`);

function bootstrap(root, gov) {
  const cr = createChange(root, gov, { title: "Initial baseline", type: "structural" });
  const { draft } = draftFile(root, gov, cr.id, "docs/product/requirements.md");
  appendFileSync(path.join(root, draft), "\n## FR-001: Triage alerts\n- Status: accepted\n- Rules: BR-001\n\nGiven an alert…\n");
  const br = draftFile(root, gov, cr.id, "docs/product/business-rules.md");
  appendFileSync(path.join(root, br.draft), "\n## BR-001: Validate before incident\n- Status: accepted\n");
  const adr = draftAdr(root, gov, cr.id, { title: "Ports and adapters" });
  assert.equal(adr.adrId, "ADR-0002");
  approveChange(root, gov, cr.id, { by: "Owner" });
  const promoted = promoteChange(root, gov, cr.id, { by: "Owner", validate: validate(root, gov) });
  return { cr, promoted };
}

test("bootstrap: drafts → approval → promotion accepts baseline 1.0.0", () => {
  const { root, gov } = project();
  const { promoted } = bootstrap(root, gov);
  assert.equal(promoted.version, "1.0.0");
  assert.equal(loadBaseline(root).status, "accepted");
  assert.match(readFileSync(path.join(root, "docs/product/requirements.md"), "utf8"), /FR-001: Triage alerts/);
  assert.ok(existsSync(path.join(root, "docs/architecture/adr/ADR-0002-ports-and-adapters.md")));
  const { report } = verifyProject(root, gov);
  assert.deepEqual(report.errors, []);
  assert.ok(!report.warnings.some((w) => w.code === "BASELINE_NOT_ACCEPTED"));
});

test("approval refuses stale drafts; promotion refuses conflicts and rolls back invalid baselines", () => {
  const { root, gov } = project();
  bootstrap(root, gov);
  const stale = createChange(root, gov, { title: "Rule tweak", type: "patch", affects: ["BR-001"] });
  draftFile(root, gov, stale.id, "docs/product/business-rules.md");
  appendFileSync(path.join(root, "docs/product/business-rules.md"), "\n<!-- edited meanwhile -->\n");
  assert.throws(() => approveChange(root, gov, stale.id, { by: "Owner" }), /drafted against an older version/);
  rejectChange(root, gov, stale.id, { by: "Owner", reason: "stale" });

  const bad = createChange(root, gov, { title: "Broken", type: "feature" });
  const { draft } = draftFile(root, gov, bad.id, "docs/product/requirements.md");
  appendFileSync(path.join(root, draft), "\n## FR-002: Refers to nothing\nSee BR-404.\n");
  approveChange(root, gov, bad.id, { by: "Owner" });
  const before = readFileSync(path.join(root, "docs/product/requirements.md"), "utf8");
  const baselineBefore = loadBaseline(root).version;
  assert.throws(() => promoteChange(root, gov, bad.id, { by: "Owner", validate: validate(root, gov) }), /rolled back.*UNKNOWN_REF/s);
  assert.equal(readFileSync(path.join(root, "docs/product/requirements.md"), "utf8"), before);
  assert.equal(loadBaseline(root).version, baselineBefore);
  assert.throws(() => closeChange(root, gov, bad.id, { by: "Owner" }), /never promoted/);
  closeChange(root, gov, bad.id, { by: "Owner", status: "withdrawn" });
  assert.deepEqual(listChanges(root, gov).map((c) => `${c.id}:${c.state}:${c.meta.status}`), ["CR-0001:approved:approved", "CR-0002:archived:rejected", "CR-0003:archived:withdrawn"]);
});

test("feature promotion bumps the minor version and records history", () => {
  const { root, gov } = project();
  bootstrap(root, gov);
  const cr = createChange(root, gov, { title: "Enrichment", type: "feature", affects: ["FR-001"], introduces: ["FR-002"] });
  const { draft } = draftFile(root, gov, cr.id, "docs/product/requirements.md");
  appendFileSync(path.join(root, draft), "\n## FR-002: Enrich alerts with threat intel\n- Status: accepted\n- Rules: BR-001\n");
  approveChange(root, gov, cr.id, { by: "Owner" });
  const r = promoteChange(root, gov, cr.id, { by: "Owner", validate: validate(root, gov) });
  assert.equal(r.version, "1.1.0");
  assert.deepEqual(loadBaseline(root).history.map((h) => h.change), ["CR-0001", "CR-0002"]);
});

test("CI gate: design must be approved before code, normative text must equal approved drafts", () => {
  const { root, gov } = project();
  bootstrap(root, gov);
  git(root, "add", "-A");
  git(root, "commit", "-qm", "Promote CR-0001");
  const gate = (opts = {}) => verifyDiff(root, gov, { base: "main", branch: opts.branch ?? "feature", prText: opts.prText ?? "", crs: opts.crs });
  const codes = (r) => r.report.errors.map((e) => e.code);

  // Trivial implementation needs no change request.
  git(root, "checkout", "-qb", "fix");
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "src/a.py"), "x = 1\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "small fix");
  assert.deepEqual(codes(gate()), []);

  // Non-trivial implementation without a change request fails; with an approved one passes.
  writeFileSync(path.join(root, "src/b.py"), Array.from({ length: 80 }, (_, i) => `v${i} = ${i}`).join("\n"));
  git(root, "add", "-A");
  git(root, "commit", "-qm", "feature without CR");
  assert.deepEqual(codes(gate()), ["IMPLEMENTATION_WITHOUT_CR"]);
  assert.deepEqual(codes(gate({ prText: "Implements stuff\n\nChange-Request: CR-0001" })), []);
  assert.deepEqual(codes(gate({ branch: "cr/CR-0001-initial" })), []);
  assert.deepEqual(codes(gate({ crs: ["CR-0042"] })), ["CR_UNKNOWN"]);

  // Implementation committed before its change request was approved in the same branch is rejected;
  // strict mode (require_prior_approval) rejects any approval inside the same change.
  const cr = createChange(root, gov, { title: "Same-branch approval", type: "feature", introduces: ["FR-002"] });
  appendFileSync(path.join(root, "docs/product/requirements.md"), "\n## FR-002: Escalate confirmed incidents\n- Status: accepted\n");
  approveChange(root, gov, cr.id, { by: "Owner" });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "approve after implementing");
  assert.deepEqual(codes(gate({ crs: [cr.id] })), ["IMPLEMENTATION_BEFORE_APPROVAL"]);
  const strict = { ...gov, change_control: { ...gov.change_control, require_prior_approval: true } };
  assert.deepEqual(codes(verifyDiff(root, strict, { base: "main", branch: "feature", crs: [cr.id] })), ["CR_APPROVED_IN_SAME_CHANGE"]);

  // Editing a normative file without promotion fails.
  git(root, "checkout", "-q", "main");
  git(root, "checkout", "-qb", "sneaky");
  appendFileSync(path.join(root, "docs/product/business-rules.md"), "\nquietly changed\n");
  git(root, "commit", "-qam", "tweak");
  assert.deepEqual(codes(gate()), ["NORMATIVE_WITHOUT_PROMOTION"]);

  // A proper promotion passes; tampering after promotion is caught.
  git(root, "checkout", "-q", "main");
  git(root, "checkout", "-qb", "cr/CR-0003-rule");
  const rule = createChange(root, gov, { title: "Clarify BR-001", type: "patch", affects: ["BR-001"] });
  const { draft } = draftFile(root, gov, rule.id, "docs/product/business-rules.md");
  appendFileSync(path.join(root, draft), "\nExample: a duplicate alert is never escalated.\n");
  approveChange(root, gov, rule.id, { by: "Owner" });
  promoteChange(root, gov, rule.id, { by: "Owner", validate: validate(root, gov) });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "promote");
  assert.deepEqual(codes(gate()), []);
  appendFileSync(path.join(root, "docs/product/business-rules.md"), "\nextra unapproved sentence\n");
  git(root, "commit", "-qam", "tamper");
  assert.deepEqual(codes(gate()), ["NORMATIVE_CHANGED_AFTER_APPROVAL"]);
});

test("CI gate: one branch may carry design, the human approval and then the implementation, in that order", () => {
  const { root, gov } = project();
  bootstrap(root, gov);
  git(root, "add", "-A");
  git(root, "commit", "-qm", "Promote CR-0001");
  const strict = { ...gov, change_control: { ...gov.change_control, require_prior_approval: true } };
  const gate = (g = gov) => verifyDiff(root, g, { base: "main", branch: "feature" });
  const codes = (r) => r.report.errors.map((e) => e.code);
  const commitAll = (message) => {
    git(root, "add", "-A");
    git(root, "commit", "-qm", message);
  };
  const design = (title) => {
    const cr = createChange(root, gov, { title, type: "feature", introduces: ["FR-002"] });
    appendFileSync(path.join(root, "docs/product/requirements.md"), "\n## FR-002: Escalate confirmed incidents\n- Status: accepted\n");
    return cr;
  };
  const implement = (id) => {
    mkdirSync(path.join(root, "src"), { recursive: true });
    writeFileSync(path.join(root, "src/escalate.py"), Array.from({ length: 80 }, (_, i) => `e${i} = ${i}`).join("\n"));
    git(root, "add", "-A");
    git(root, "commit", "-qm", "Implement escalation", "-m", `Change-Request: ${id}`);
  };

  // Design → approval → implementation in one branch passes by default; strict mode wants the design merged first.
  git(root, "checkout", "-qb", "ordered");
  const ordered = design("Ordered flow");
  commitAll("Design: escalation");
  approveChange(root, gov, ordered.id, { by: "Owner" });
  commitAll(`Approve ${ordered.id}`);
  implement(ordered.id);
  assert.deepEqual(codes(gate()), []);
  assert.deepEqual(codes(gate(strict)), ["CR_APPROVED_IN_SAME_CHANGE"]);

  // Implementation committed before the approval commit is refused, naming the commit and the CR.
  git(root, "checkout", "-q", "main");
  git(root, "checkout", "-qb", "reversed");
  const reversed = design("Reversed flow");
  commitAll("Design: escalation");
  implement(reversed.id);
  const early = git(root, "rev-parse", "--short=7", "HEAD").trim();
  approveChange(root, gov, reversed.id, { by: "Owner" });
  commitAll(`Approve ${reversed.id}`);
  const result = gate();
  assert.deepEqual(codes(result), ["IMPLEMENTATION_BEFORE_APPROVAL"]);
  assert.ok(result.report.errors[0].message.includes(early) && result.report.errors[0].message.includes(reversed.id), result.report.errors[0].message);

  // Squashed: one commit with design, approval and implementation passes because the CR is approved in it.
  git(root, "checkout", "-q", "main");
  git(root, "checkout", "-qb", "squashed");
  const squashed = design("Squashed flow");
  approveChange(root, gov, squashed.id, { by: "Owner" });
  implement(squashed.id);
  assert.equal(git(root, "rev-list", "--count", "main..HEAD").trim(), "1");
  assert.deepEqual(codes(gate()), []);

  // A rejected change request never authorizes implementation, whatever the order.
  git(root, "checkout", "-q", "main");
  git(root, "checkout", "-qb", "rejected");
  const rejected = createChange(root, gov, { title: "Rejected flow", type: "feature" });
  rejectChange(root, gov, rejected.id, { by: "Owner", reason: "no" });
  commitAll(`Reject ${rejected.id}`);
  implement(rejected.id);
  assert.deepEqual(codes(gate()), ["CR_NOT_APPROVED"]);
});

test("direct design flow: design agents edit docs/, approval accepts it, CI separates design from code", () => {
  const { root, gov } = project();
  const gate = (opts = {}) => verifyDiff(root, gov, { base: "main", branch: opts.branch ?? "feature", prText: opts.prText ?? "" });
  const codes = (r) => r.report.errors.map((e) => e.code);

  // Design PR: BMAD/design agents write the baseline directly inside CR-0001.
  git(root, "checkout", "-qb", "cr/CR-0001-baseline");
  const cr = createChange(root, gov, { title: "Initial baseline", type: "structural" });
  mkdirSync(path.join(root, "docs/design/prd"), { recursive: true });
  writeFileSync(path.join(root, "docs/design/prd/prd.md"), "#### FR-1: Triage alerts\n\nAnalysts triage. Constrained by BR-1.\n\n- **NFR-1**: p95 under 2 s.\n");
  appendFileSync(path.join(root, "docs/product/business-rules.md"), "\n## BR-1: Validate before incident\n- Status: accepted\n");
  const approved = approveChange(root, gov, cr.id, { by: "Owner", validate: validate(root, gov) });
  assert.equal(approved.meta.baseline_after, "1.0.0");
  assert.deepEqual([approved.meta.accepted_files].flat().sort(), ["docs/design/prd/prd.md", "docs/product/business-rules.md"]);
  assert.equal(loadBaseline(root).status, "accepted");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "Design: initial baseline");
  assert.deepEqual(codes(gate()), [], "design PR with an approved CR passes");

  // Editing the design after approval is not covered by that approval.
  appendFileSync(path.join(root, "docs/design/prd/prd.md"), "\n#### FR-2: Sneaked in after approval\n");
  git(root, "commit", "-qam", "late edit");
  assert.deepEqual(codes(gate()), ["NORMATIVE_CHANGED_AFTER_APPROVAL"]);
  git(root, "reset", "-q", "--hard", "HEAD~1");

  // Approval refuses an inconsistent baseline.
  git(root, "checkout", "-q", "main");
  git(root, "merge", "-q", "--ff-only", "cr/CR-0001-baseline");
  const bad = createChange(root, gov, { title: "Broken design", type: "feature" });
  appendFileSync(path.join(root, "docs/design/prd/prd.md"), "\n#### FR-3: Uses BR-99\n");
  assert.throws(() => approveChange(root, gov, bad.id, { by: "Owner", validate: validate(root, gov) }), /inconsistent.*UNKNOWN_REF/s);
  git(root, "checkout", "-q", "--", "docs");
  git(root, "clean", "-qfd", "changes");

  // Implementation PR afterwards: authorized by the CR approved on main.
  git(root, "checkout", "-qb", "impl");
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "src/triage.py"), Array.from({ length: 80 }, (_, i) => `x${i} = ${i}`).join("\n"));
  git(root, "add", "-A");
  git(root, "commit", "-qm", "Implement triage", "-m", "Change-Request: CR-0001");
  assert.deepEqual(codes(gate()), []);
});

test("untracked accepted baseline: verify warns, and approval still sees deletions and edits (fingerprints, not Git)", () => {
  const { root, gov } = project();
  const cr = createChange(root, gov, { title: "Initial baseline", type: "structural" });
  mkdirSync(path.join(root, "docs/design/prd"), { recursive: true });
  writeFileSync(path.join(root, "docs/design/prd/prd.md"), "#### FR-1: Triage alerts\n\nAnalysts triage.\n");
  writeFileSync(path.join(root, "docs/design/notes.md"), "# Notes\n\nContext.\n");
  approveChange(root, gov, cr.id, { by: "Owner", validate: validate(root, gov) });
  const warnings = verifyProject(root, gov).report.warnings.map((w) => w.code);
  assert.ok(warnings.includes("BASELINE_UNTRACKED"), `untracked baseline is reported (${warnings})`);

  // Consolidation: one accepted file is deleted, another edited, while still untracked in Git.
  const next = createChange(root, gov, { title: "Consolidate", type: "structural" });
  execFileSync(process.platform === "win32" ? "cmd" : "rm", process.platform === "win32" ? ["/c", "del", path.join(root, "docs/design/notes.md")] : [path.join(root, "docs/design/notes.md")]);
  appendFileSync(path.join(root, "docs/design/prd/prd.md"), "\nNotes merged here.\n");
  const approved = approveChange(root, gov, next.id, { by: "Owner", validate: validate(root, gov) });
  const files = [approved.meta.accepted_files].flat();
  assert.ok(files.includes("docs/design/notes.md"), `deletion detected without Git (${files})`);
  assert.ok(files.includes("docs/design/prd/prd.md"));
  const last = loadBaseline(root).history.at(-1);
  assert.equal(last.sha256["docs/design/notes.md"], null, "the deletion is recorded");

  git(root, "add", "-A");
  git(root, "commit", "-qm", "baseline");
  assert.ok(!verifyProject(root, gov).report.warnings.some((w) => w.code === "BASELINE_UNTRACKED"), "committed baseline: no warning");
});
