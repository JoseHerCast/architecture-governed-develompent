// ID registry (ledger) in baseline.json and the approval integrity checks that rely on it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PATHS, loadBaseline, loadGovernance } from "../../tools/agd/lib/config.mjs";
import { approveChange, closeChange, createChange, draftFile, findChange, promoteChange, rejectChange } from "../../tools/agd/lib/changes.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { verifyDiff, verifyProject } from "../../tools/agd/lib/verify.mjs";

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

const PRD = "docs/design/prd/prd.md";

function project({ withGit = false } = {}) {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-ledger-")), "repo");
  initProject(root, { name: "ledger", owners: ["@owner"] });
  if (withGit) {
    git(root, "init", "-q", "-b", "main");
    git(root, "config", "user.name", "Tester");
    git(root, "config", "user.email", "t@example.com");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "init");
  }
  return { root, gov: loadGovernance(root) };
}

const validate = (root, gov) => () => verifyProject(root, gov).report.errors.map((e) => `${e.code}: ${e.message}`);
const writePrd = (root, text) => {
  mkdirSync(path.join(root, "docs/design/prd"), { recursive: true });
  writeFileSync(path.join(root, PRD), text);
};
const prd = (root) => readFileSync(path.join(root, PRD), "utf8");

/** Committed accepted baseline 1.0.0: FR-1 and NFR-1 in the PRD, BR-1 in the business rules (direct design flow). */
function accepted() {
  const p = project({ withGit: true });
  const cr = createChange(p.root, p.gov, { title: "Initial baseline", type: "structural", scope: ["src/**"], introduces: ["FR-1", "NFR-1", "BR-1"] });
  writePrd(p.root, "#### FR-1: Triage alerts\n\nAnalysts triage.\n\n- **NFR-1**: p95 under 2 s.\n");
  appendFileSync(path.join(p.root, "docs/product/business-rules.md"), "\n## BR-1: Validate before incident\n- Status: accepted\n");
  approveChange(p.root, p.gov, cr.id, { by: "Owner", validate: validate(p.root, p.gov) });
  git(p.root, "add", "-A");
  git(p.root, "commit", "-qm", "baseline 1.0.0");
  return p;
}

test("approval records every ID in a cumulative registry and the diff on the history entry", () => {
  const { root, gov } = accepted();
  const baseline = loadBaseline(root);
  assert.deepEqual(baseline.ids["FR-1"], { title: "Triage alerts", status: "accepted", cr: "CR-0001", version: "1.0.0" });
  assert.equal(baseline.ids["NFR-1"].cr, "CR-0001");
  assert.ok(baseline.history.at(-1).ids.added.includes("FR-1"));

  const cr = createChange(root, gov, { title: "Enrich", type: "feature", scope: ["src/**"], affects: ["FR-1"], introduces: ["FR-2"] });
  writePrd(root, `${prd(root)}\n#### FR-2: Enrich alerts\n\nWith threat intel.\n`);
  approveChange(root, gov, cr.id, { by: "Owner", validate: validate(root, gov) });
  const after = loadBaseline(root);
  assert.deepEqual(after.history.at(-1).ids, { added: ["FR-2"], changed: [], removed: [] });
  assert.deepEqual(after.ids["FR-2"], { title: "Enrich alerts", status: "accepted", cr: "CR-0002", version: "1.1.0" });
  assert.equal(after.ids["FR-1"].cr, "CR-0001", "the defining CR is kept");
});

test("CR_EMPTY: a change request without design changes cannot be approved", () => {
  const { root, gov } = accepted();
  const cr = createChange(root, gov, { title: "Nothing", type: "feature", scope: ["src/**"] });
  const before = readFileSync(path.join(root, PATHS.baseline), "utf8");
  assert.throws(() => approveChange(root, gov, cr.id, { by: "Owner" }), { code: "CR_EMPTY" });
  assert.equal(readFileSync(path.join(root, PATHS.baseline), "utf8"), before, "nothing written");
  assert.equal(findChange(root, gov, cr.id).state, "proposed");
});

test("INTRODUCED_MISSING: every introduced ID must exist after approval", () => {
  const { root, gov } = accepted();
  const cr = createChange(root, gov, { title: "Claims FR-2", type: "feature", scope: ["src/**"], introduces: ["FR-2"] });
  writePrd(root, `${prd(root)}\nMore context, but no FR-2.\n`);
  assert.throws(() => approveChange(root, gov, cr.id, { by: "Owner" }), { code: "INTRODUCED_MISSING" });
  assert.equal(loadBaseline(root).version, "1.0.0");
});

test("ID_REUSED: an introduced ID that was defined before is refused", () => {
  const { root, gov } = accepted();
  const cr = createChange(root, gov, { title: "Redefine FR-1", type: "feature", scope: ["src/**"], introduces: ["FR-1"] });
  writePrd(root, prd(root).replace("Analysts triage.", "Something else entirely."));
  assert.throws(() => approveChange(root, gov, cr.id, { by: "Owner" }), { code: "ID_REUSED" });
});

test("ID_REMOVED: deleting a registered ID is refused at approval and reported by verify", () => {
  const { root, gov } = accepted();
  const cr = createChange(root, gov, { title: "Drop NFR-1", type: "feature", scope: ["src/**"] });
  writePrd(root, "#### FR-1: Triage alerts\n\nAnalysts triage.\n");
  assert.throws(() => approveChange(root, gov, cr.id, { by: "Owner" }), { code: "ID_REMOVED" });
  const codes = verifyProject(root, gov).report.errors.map((e) => e.code);
  assert.ok(codes.includes("ID_REMOVED"), `verify reports the deletion (${codes})`);
});

test("ID_CHANGED_WITHOUT_AFFECTS: retitling an ID requires listing it in affects", () => {
  const { root, gov } = accepted();
  const silent = createChange(root, gov, { title: "Retitle", type: "feature", scope: ["src/**"] });
  writePrd(root, prd(root).replace("Triage alerts", "Close alerts automatically"));
  assert.throws(() => approveChange(root, gov, silent.id, { by: "Owner" }), { code: "ID_CHANGED_WITHOUT_AFFECTS" });
  rejectChange(root, gov, silent.id, { by: "Owner" });

  const declared = createChange(root, gov, { title: "Retitle FR-1", type: "feature", scope: ["src/**"], affects: ["FR-1"] });
  approveChange(root, gov, declared.id, { by: "Owner" });
  const b = loadBaseline(root);
  assert.deepEqual(b.history.at(-1).ids.changed, ["FR-1"]);
  assert.equal(b.ids["FR-1"].title, "Close alerts automatically");
});

test("an added ID missing from introduces is only a warning", () => {
  const { root, gov } = accepted();
  const cr = createChange(root, gov, { title: "Undeclared", type: "feature", scope: ["src/**"] });
  writePrd(root, `${prd(root)}\n#### FR-2: Undeclared requirement\n`);
  const approved = approveChange(root, gov, cr.id, { by: "Owner" });
  assert.deepEqual(approved.warnings.map((w) => w.code), ["ID_NOT_INTRODUCED"]);
  assert.equal(loadBaseline(root).ids["FR-2"].cr, cr.id);
});

test("promotion runs the same checks and rolls back on a reused ID", () => {
  const { root, gov } = accepted();
  const cr = createChange(root, gov, { title: "Reuse via draft", type: "feature", scope: ["src/**"], introduces: ["NFR-1"] });
  const { draft } = draftFile(root, gov, cr.id, PRD);
  appendFileSync(path.join(root, draft), "\nExtra text.\n");
  approveChange(root, gov, cr.id, { by: "Owner" });
  const before = prd(root);
  assert.throws(() => promoteChange(root, gov, cr.id, { by: "Owner" }), { code: "ID_REUSED" });
  assert.equal(prd(root), before, "docs restored");
  assert.equal(loadBaseline(root).version, "1.0.0");
});

test("legacy baseline without a registry is seeded without attributing existing IDs to the new CR", () => {
  const { root, gov } = accepted();
  const file = path.join(root, PATHS.baseline);
  const legacy = JSON.parse(readFileSync(file, "utf8"));
  delete legacy.ids;
  for (const h of legacy.history) delete h.ids;
  writeFileSync(file, JSON.stringify(legacy, null, 2));
  git(root, "commit", "-qam", "legacy baseline without a registry");

  // BR-1 lives in a file this CR does not change, so it certainly existed before.
  const reuse = createChange(root, gov, { title: "Reuse BR-1", type: "feature", scope: ["src/**"], introduces: ["BR-1"] });
  writePrd(root, `${prd(root)}\nMore context.\n`);
  assert.throws(() => approveChange(root, gov, reuse.id, { by: "Owner" }), { code: "ID_REUSED" }, "an ID in an unchanged file pre-existed");
  rejectChange(root, gov, reuse.id, { by: "Owner" });

  const cr = createChange(root, gov, { title: "Enrich", type: "feature", scope: ["src/**"], introduces: ["FR-2"] });
  writePrd(root, `${prd(root)}\n#### FR-2: Enrich alerts\n`);
  approveChange(root, gov, cr.id, { by: "Owner" });
  const b = loadBaseline(root);
  assert.equal(b.ids["FR-1"].cr, null, "pre-existing IDs are not attributed to the CR");
  assert.equal(b.ids["NFR-1"].cr, null);
  assert.equal(b.ids["BR-1"].cr, null);
  assert.equal(b.ids["FR-2"].cr, cr.id);
  assert.deepEqual(b.history.at(-1).ids, { added: ["FR-2"], changed: [], removed: [], seeded: true });
});

test("CI gate: rejected, withdrawn or already closed change requests do not authorize implementation", () => {
  const { root, gov } = project({ withGit: true });
  const base = createChange(root, gov, { title: "Initial baseline", type: "structural", scope: ["src/**"], introduces: ["FR-1"] });
  writePrd(root, "#### FR-1: Triage alerts\n");
  approveChange(root, gov, base.id, { by: "Owner", validate: validate(root, gov) });
  const rejected = createChange(root, gov, { title: "Rejected idea", type: "feature", scope: ["src/**"] });
  rejectChange(root, gov, rejected.id, { by: "Owner" });
  const withdrawn = createChange(root, gov, { title: "Withdrawn idea", type: "feature", scope: ["src/**"], introduces: ["FR-3"] });
  writePrd(root, `${prd(root)}
#### FR-3: Withdrawn thing
`);
  approveChange(root, gov, withdrawn.id, { by: "Owner", validate: validate(root, gov) });
  closeChange(root, gov, withdrawn.id, { by: "Owner", status: "withdrawn" });
  const done = createChange(root, gov, { title: "Done", type: "feature", scope: ["src/**"], introduces: ["FR-2"] });
  writePrd(root, `${prd(root)}\n#### FR-2: Done thing\n`);
  approveChange(root, gov, done.id, { by: "Owner", validate: validate(root, gov) });
  closeChange(root, gov, done.id, { by: "Owner" });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "design");

  git(root, "checkout", "-qb", "impl");
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "src/x.py"), Array.from({ length: 80 }, (_, i) => `x${i} = ${i}`).join("\n"));
  git(root, "add", "-A");
  git(root, "commit", "-qm", "implement");
  const codes = (crs) => verifyDiff(root, gov, { base: "main", branch: "impl", crs }).report.errors.map((e) => e.code);
  assert.deepEqual(codes([rejected.id]), ["CR_NOT_APPROVED"]);
  assert.deepEqual(codes([withdrawn.id]), ["CR_NOT_APPROVED"]);
  assert.deepEqual(codes([done.id]), ["CR_CLOSED"], "implemented and closed on the base branch: a new change request is needed");
  assert.deepEqual(codes([base.id]), []);
});
