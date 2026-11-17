// Acceptance criteria in the change request, the deterministic work order (`agd plan`) and closing against criteria.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadGovernance } from "../../tools/agd/lib/config.mjs";
import { approveChange, changeCriteria, closeChange, createChange, criteriaFromInput, draftFile, findChange, parseAcceptance, promoteChange, startChange, stopChange } from "../../tools/agd/lib/changes.mjs";
import { WORK_ORDER_MARKER, renderPlan, workOrderBlock } from "../../tools/agd/lib/plan.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

const PRD = "docs/design/prd/prd.md";
const CLI = path.resolve("tools/agd/agd.mjs");
const run = (root, ...args) => execFileSync("node", [CLI, ...args], { cwd: root, encoding: "utf8", stdio: "pipe" });
const prd = (root) => readFileSync(path.join(root, PRD), "utf8");
const writeDoc = (root, rel, text) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const criterion = (ids, text) => ({ ids, text });

/** Committed accepted baseline 1.0.0 (CR-0001): FR-1 and NFR-1 in the PRD, BR-1, one component and one architecture rule. */
function accepted() {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-plan-")), "repo");
  initProject(root, { name: "plan", owners: ["@owner"] });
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
    introduces: ["FR-1", "NFR-1", "BR-1"],
    acceptance: [criterion(["FR-1"], "Analysts can triage an alert.")],
  });
  writeDoc(root, PRD, "#### FR-1: Triage alerts\n\nAnalysts triage.\n\n- **NFR-1**: p95 under 2 s.\n");
  appendFileSync(path.join(root, "docs/product/business-rules.md"), "\n## BR-1: Validate before incident\n- Status: accepted\n");
  writeDoc(root, "docs/architecture/components.json", JSON.stringify({ components: [{ id: "triage", description: "Alert triage", paths: ["src/triage/**"], refs: ["FR-1", "BR-1"] }] }, null, 2));
  writeDoc(root, "docs/architecture/rules.json", JSON.stringify({ rules: [{ id: "AR-1", description: "Core is pure", from: ["src/triage/core/**"], forbid_paths: ["src/adapters/**"] }, { id: "AR-2", description: "Web stays thin", from: ["web/**"], forbid_paths: ["src/**"] }] }, null, 2));
  approveChange(root, gov, cr.id, { by: "Owner" });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "baseline 1.0.0");
  return { root, gov, base: cr };
}

/** A proposed feature (CR-0002) that introduces FR-2, with two criteria. */
function enrichment(root, gov, overrides = {}) {
  const cr = createChange(root, gov, {
    title: "Enrich alerts",
    type: "feature",
    scope: ["src/triage/**", "tests/triage/**"],
    introduces: ["FR-2"],
    acceptance: [criterion(["FR-2", "BR-1"], "An enriched alert shows its threat-intel source, with commas, kept verbatim."), criterion(["NFR-1"], "Enrichment adds under 200 ms at p95.")],
    ...overrides,
  });
  writeDoc(root, PRD, `${prd(root)}\n#### FR-2: Enrich alerts\n\nWith threat intel.\n`);
  return cr;
}

test("parseAcceptance: criteria carry a stable ID, the verbatim text and their governing IDs", () => {
  const text = [
    "# CR-0002: X",
    "",
    "## 5. Alternatives considered",
    "- AC-9 [FR-9]: not in the acceptance section, ignored",
    "",
    "## 6. Acceptance criteria",
    "<!-- Example:",
    "     - AC-1 [FR-3, BR-2]: inside a comment, ignored -->",
    "- AC-1 [FR-2, BR-1]: An enriched alert shows its source: name, and URL.",
    "",
    "* AC-2 [NFR-1]: Under 200 ms.",
    "",
    "## 7. Verification plan",
    "- AC-3 [FR-1]: outside again",
  ].join("\n");
  const { criteria, problems } = parseAcceptance(text);
  assert.deepEqual(problems, []);
  assert.deepEqual(criteria, [
    { id: "AC-1", ids: ["FR-2", "BR-1"], text: "An enriched alert shows its source: name, and URL.", line: 9 },
    { id: "AC-2", ids: ["NFR-1"], text: "Under 200 ms.", line: 11 },
  ]);
  assert.deepEqual(parseAcceptance("# No section\n"), { criteria: [], problems: [] });
});

test("parseAcceptance: malformed lines are reported with their line, never skipped", () => {
  const section = (...lines) => parseAcceptance(["## 6. Acceptance criteria", ...lines, "## 7. Verification plan"].join("\n"));
  const bad = section("- AC-1 [FR-1]: fine", "- The system is fast", "- AC-2: no governing IDs", "- AC-3 []: empty list", "- AC-4 [fast]: not an ID", "Free prose.", "- AC-1 [FR-1]: duplicate ID");
  assert.deepEqual(bad.criteria.map((c) => c.id), ["AC-1"]);
  assert.equal(bad.problems.length, 6);
  for (const [i, line] of [3, 4, 5, 6, 7, 8].entries()) assert.match(bad.problems[i], new RegExp(`line ${line}\\b`));
  assert.match(bad.problems.at(-1), /AC-1.*twice|duplicate/i);
});

test("approval: feature and structural CRs need acceptance criteria that cite known IDs; patches may have none", () => {
  const { root, gov } = accepted();
  const bare = enrichment(root, gov, { acceptance: [] });
  assert.throws(() => approveChange(root, gov, bare.id, { by: "Owner" }), (e) => e.code === "CR_ACCEPTANCE_MISSING" && /CR_ACCEPTANCE_MISSING/.test(e.message) && /AC-1 \[/.test(e.message));
  assert.equal(findChange(root, gov, bare.id).state, "proposed");

  // A malformed line is an error, not a missing criterion.
  const file = findChange(root, gov, bare.id).file;
  const original = readFileSync(file, "utf8");
  writeFileSync(file, original.replace("## 7. Verification plan", "- The alert is enriched\n\n## 7. Verification plan"));
  assert.throws(() => approveChange(root, gov, bare.id, { by: "Owner" }), { code: "CR_ACCEPTANCE_MALFORMED" });

  // A cited ID must exist once the change is accepted: FR-2 is introduced by this CR, FR-77 is nowhere.
  writeFileSync(file, original.replace("## 7. Verification plan", "- AC-1 [FR-2]: Enriched.\n- AC-2 [FR-77]: Unknown.\n\n## 7. Verification plan"));
  assert.throws(() => approveChange(root, gov, bare.id, { by: "Owner" }), (e) => e.code === "CR_ACCEPTANCE_UNKNOWN_ID" && /AC-2/.test(e.message) && /FR-77/.test(e.message));
  writeFileSync(file, original.replace("## 7. Verification plan", "- AC-1 [FR-2]: Enriched.\n\n## 7. Verification plan"));
  assert.equal(approveChange(root, gov, bare.id, { by: "Owner" }).state, "approved");

  const patch = createChange(root, gov, { title: "Fix triage defect", type: "patch", scope: ["src/triage/**"] });
  assert.equal(approveChange(root, gov, patch.id, { by: "Owner" }).state, "approved", "a patch may have no criteria");

  // With drafts the check runs at approval and again at promotion; projects may switch it off.
  const drafted = createChange(root, gov, { title: "Drafted", type: "feature", scope: ["src/**"], introduces: ["FR-3"] });
  const { draft } = draftFile(root, gov, drafted.id, PRD);
  appendFileSync(path.join(root, draft), "\n#### FR-3: Drafted thing\n");
  assert.throws(() => approveChange(root, gov, drafted.id, { by: "Owner" }), { code: "CR_ACCEPTANCE_MISSING" });
  const lenient = { ...gov, change_control: { ...gov.change_control, require_acceptance: false } };
  approveChange(root, lenient, drafted.id, { by: "Owner" });
  assert.throws(() => promoteChange(root, gov, drafted.id, { by: "Owner" }), { code: "CR_ACCEPTANCE_MISSING" });
  assert.equal(promoteChange(root, lenient, drafted.id, { by: "Owner" }).version, "1.2.0");
});

test("agd plan: a deterministic work order with scope, criteria, governing IDs, components, rules and checks", () => {
  const { root, gov } = accepted();
  const cr = enrichment(root, gov);
  assert.throws(() => renderPlan(root, gov, cr.id), (e) => e.code === "CR_NOT_APPROVED" && /CR_NOT_APPROVED/.test(e.message) && /proposed/.test(e.message));
  assert.throws(() => run(root, "plan", cr.id), (e) => /CR_NOT_APPROVED/.test(e.stderr));
  approveChange(root, gov, cr.id, { by: "Owner" });

  const plan = run(root, "plan", cr.id);
  assert.equal(run(root, "plan", cr.id), plan, "same input, same bytes");
  assert.equal(plan, `${renderPlan(root, gov, cr.id)}\n`);
  assert.match(plan, /CR-0002: Enrich alerts/);
  assert.match(plan, /feature/);
  assert.match(plan, /approved/);
  assert.match(plan, /v1\.1\.0/);
  for (const glob of ["src/triage/**", "tests/triage/**"]) assert.ok(plan.includes(`- ${glob}`), plan);
  assert.ok(plan.includes("CR-0002/AC-1") && plan.includes("CR-0002/AC-2"), plan);
  assert.ok(plan.includes("An enriched alert shows its threat-intel source, with commas, kept verbatim."), "verbatim text");
  assert.match(plan, /FR-2 \[accepted\] Enrich alerts — docs\/design\/prd\/prd\.md:\d+/);
  assert.match(plan, /BR-1 \[accepted\] Validate before incident — docs\/product\/business-rules\.md:\d+/);
  assert.match(plan, /triage: src\/triage\/\*\*/, "component and its code paths");
  assert.match(plan, /CR-0002\/AC-2[\s\S]*NFR-1[\s\S]*none mapped/, "a criterion whose IDs map to no component says so");
  assert.ok(plan.includes("AR-1") && !plan.includes("AR-2"), "only the rules whose from overlaps the scope");
  assert.ok(plan.includes("node .engineering/agd/agd.mjs arch check") && plan.includes("node .engineering/agd/agd.mjs verify"));
  assert.ok(plan.includes("Change-Request: CR-0002"));

  // Archived change requests still render (what was built against).
  closeChange(root, gov, cr.id, { by: "Owner", met: ["all"] });
  assert.match(run(root, "plan", cr.id), /archived \(implemented\)/);
});

test("work-order block: the full plan for a single approved CR, a pointer otherwise, capped in size", () => {
  const { root, gov, base } = accepted();
  const one = workOrderBlock(root, gov);
  assert.equal(one.mode, "plan");
  assert.equal(one.cr, base.id);
  assert.ok(one.text.startsWith(`${WORK_ORDER_MARKER}\n`));
  assert.ok(one.text.includes(renderPlan(root, gov, base.id)));
  assert.match(one.text, /outrank/);

  const capped = workOrderBlock(root, gov, { maxChars: 300 });
  assert.equal(capped.truncated, true);
  assert.ok(capped.text.includes(`node .engineering/agd/agd.mjs plan ${base.id}`), "the truncation line names the command");
  assert.ok(capped.text.length < one.text.length);

  const cr = enrichment(root, gov);
  approveChange(root, gov, cr.id, { by: "Owner" });
  const two = workOrderBlock(root, gov);
  assert.equal(two.mode, "pointer");
  assert.ok(two.text.startsWith(`${WORK_ORDER_MARKER}\n`));
  assert.ok(two.text.includes("CR-0001") && two.text.includes("CR-0002"));
  assert.ok(two.text.includes("node .engineering/agd/agd.mjs plan <CR>"));
  assert.ok(!two.text.includes("CR-0002/AC-1"));
});

test("change close: implemented needs every criterion stated as met or waived, exactly once", () => {
  const { root, gov } = accepted();
  const cr = enrichment(root, gov);
  approveChange(root, gov, cr.id, { by: "Owner" });
  assert.deepEqual(changeCriteria(findChange(root, gov, cr.id)).criteria.map((c) => c.id), ["AC-1", "AC-2"]);

  assert.throws(() => closeChange(root, gov, cr.id, { by: "Owner" }), (e) => e.code === "CR_CRITERIA_UNSTATED" && /AC-1, AC-2/.test(e.message) && /--met/.test(e.message));
  assert.throws(() => closeChange(root, gov, cr.id, { by: "Owner", met: ["AC-1"] }), (e) => e.code === "CR_CRITERIA_UNSTATED" && /AC-2/.test(e.message) && !/AC-1,/.test(e.message));
  assert.throws(() => closeChange(root, gov, cr.id, { by: "Owner", met: ["AC-1", "AC-2"], waived: ["AC-2"] }), { code: "CR_CRITERIA_INVALID" }, "stated twice");
  assert.throws(() => closeChange(root, gov, cr.id, { by: "Owner", met: ["AC-1", "AC-1", "AC-2"] }), { code: "CR_CRITERIA_INVALID" }, "duplicate");
  assert.throws(() => closeChange(root, gov, cr.id, { by: "Owner", met: ["all"], waived: ["AC-7"] }), (e) => e.code === "CR_CRITERIA_INVALID" && /AC-7/.test(e.message), "unknown");
  assert.equal(findChange(root, gov, cr.id).state, "approved", "nothing moved");

  const closed = closeChange(root, gov, cr.id, { by: "Owner", met: ["CR-0002/AC-1"], waived: ["ac-2"] });
  assert.equal(closed.meta.status, "implemented");
  assert.deepEqual(closed.meta.criteria_met, ["AC-1"]);
  assert.deepEqual(closed.meta.criteria_waived, ["AC-2"]);
});

test("change close: --met all through the CLI; withdrawn and CRs without criteria close as before", () => {
  const { root, gov, base } = accepted();
  const cr = enrichment(root, gov);
  approveChange(root, gov, cr.id, { by: "Owner" });
  assert.throws(() => run(root, "change", "close", cr.id, "--by", "Owner"), (e) => /CR_CRITERIA_UNSTATED/.test(e.stderr) && /AC-1, AC-2/.test(e.stderr));
  run(root, "change", "close", cr.id, "--by", "Owner", "--met", "all", "--waived", "AC-2");
  const closed = findChange(root, gov, cr.id);
  assert.deepEqual([closed.meta.criteria_met, closed.meta.criteria_waived], [["AC-1"], ["AC-2"]]);

  const withdrawn = closeChange(root, gov, base.id, { by: "Owner", status: "withdrawn" });
  assert.equal(withdrawn.meta.status, "withdrawn");
  assert.equal(withdrawn.meta.criteria_met, undefined);

  const patch = createChange(root, gov, { title: "Fix defect", type: "patch", scope: ["src/triage/**"] });
  approveChange(root, gov, patch.id, { by: "Owner" });
  assert.equal(closeChange(root, gov, patch.id, { by: "Owner" }).meta.status, "implemented");
  assert.match(run(root, "help"), /plan <CR>[\s\S]*--met/);
});

test("change close: --met or --waived on a CR without criteria is an error, not ignored", () => {
  const { root, gov } = accepted();
  const patch = createChange(root, gov, { title: "Fix defect", type: "patch", scope: ["src/triage/**"] });
  approveChange(root, gov, patch.id, { by: "Owner" });
  assert.throws(() => closeChange(root, gov, patch.id, { by: "Owner", met: ["all"] }), (e) => e.code === "CR_CRITERIA_INVALID" && /CR_CRITERIA_INVALID/.test(e.message) && /no acceptance criteria/.test(e.message));
  assert.throws(() => run(root, "change", "close", patch.id, "--by", "Owner", "--waived", "AC-1"), (e) => /CR_CRITERIA_INVALID/.test(e.stderr));
  assert.equal(findChange(root, gov, patch.id).state, "approved", "nothing moved");
  assert.equal(closeChange(root, gov, patch.id, { by: "Owner" }).meta.status, "implemented");
});

test("change new --criteria: writes criterion lines in the documented format and numbers them", () => {
  assert.deepEqual(criteriaFromInput(["FR-3,BR-2: A duplicate alert is never escalated.", "- AC-5 [NFR-1]: Under 200 ms.", "[FR-1]: Third."]), [
    { id: "AC-1", ids: ["FR-3", "BR-2"], text: "A duplicate alert is never escalated." },
    { id: "AC-5", ids: ["NFR-1"], text: "Under 200 ms." },
    { id: "AC-6", ids: ["FR-1"], text: "Third." },
  ]);
  assert.deepEqual(criteriaFromInput("FR-1: one; FR-2 , BR-1: two: with a colon").map((c) => [c.id, c.ids, c.text]), [["AC-1", ["FR-1"], "one"], ["AC-2", ["FR-2", "BR-1"], "two: with a colon"]]);
  for (const bad of ["no ids here", "fast: not an ID", "FR-1:", "AC-1 [FR-1]: a; AC-1 [FR-2]: twice"]) {
    assert.throws(() => criteriaFromInput(bad), (e) => e.code === "CR_ACCEPTANCE_MALFORMED" && /--criteria/.test(e.message), bad);
  }

  const { root, gov } = accepted();
  const out = run(root, "change", "new", "Enrich alerts", "--scope", "src/**", "--introduces", "FR-2", "--criteria", "FR-1,BR-1: Enriched alerts show their source.", "--criteria", "NFR-1: Under 200 ms.; FR-1: Third.");
  const cr = findChange(root, gov, /CR-\d{4}/.exec(out)[0]);
  assert.equal(cr.id, "CR-0002");
  const text = readFileSync(cr.file, "utf8");
  assert.ok(text.includes("- AC-1 [FR-1, BR-1]: Enriched alerts show their source.\n- AC-2 [NFR-1]: Under 200 ms.\n- AC-3 [FR-1]: Third.\n"), text);
  assert.deepEqual(changeCriteria(cr).problems, []);
  assert.deepEqual(changeCriteria(cr).criteria.map((c) => c.id), ["AC-1", "AC-2", "AC-3"]);
  assert.throws(() => run(root, "change", "new", "Bad", "--criteria", "just prose"), (e) => /CR_ACCEPTANCE_MALFORMED/.test(e.stderr));
  assert.throws(() => findChange(root, gov, "CR-0003"), { code: "CR_NOT_FOUND" }, "a refused creation leaves no change request behind");
  assert.match(run(root, "help"), /--criteria/);
});

test("work-order block: with several approved CRs the started change gets its full plan", () => {
  const { root, gov, base } = accepted();
  const cr = enrichment(root, gov);
  approveChange(root, gov, cr.id, { by: "Owner" });
  assert.equal(workOrderBlock(root, gov).mode, "pointer");
  startChange(root, gov, cr.id, { by: "Owner" });
  const started = workOrderBlock(root, gov);
  assert.equal(started.mode, "plan");
  assert.equal(started.cr, cr.id);
  assert.ok(started.text.includes(renderPlan(root, gov, cr.id)));
  assert.ok(!started.text.includes(`Work order ${base.id}`));
  stopChange(root);
  assert.equal(workOrderBlock(root, gov).mode, "pointer");
  // A started change that is no longer approved is not the one to build: the remaining approved one is.
  startChange(root, gov, cr.id, { by: "Owner" });
  closeChange(root, gov, cr.id, { by: "Owner", met: ["all"] });
  assert.equal(workOrderBlock(root, gov).cr, base.id);
});
