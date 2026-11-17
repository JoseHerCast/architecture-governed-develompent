// ID registry (ledger) in baseline.json and the approval integrity checks that rely on it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PATHS, loadBaseline, loadGovernance } from "../../tools/agd/lib/config.mjs";
import { approveChange, changeDigest, closeChange, createChange as createBare, draftFile, findChange, promoteChange, rejectChange, renderDigest } from "../../tools/agd/lib/changes.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { verifyDiff, verifyProject } from "../../tools/agd/lib/verify.mjs";

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

const PRD = "docs/design/prd/prd.md";

/** Feature and structural change requests need an acceptance criterion to be approved; `ac` is the ID it cites. */
const createChange = (root, gov, { ac = "FR-1", ...opts }) =>
  createBare(root, gov, { acceptance: opts.type === "patch" ? [] : [{ ids: [ac], text: "Behaves as the baseline states." }], ...opts });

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
const CLI = path.resolve("tools/agd/agd.mjs");
const RULES_FILE = "docs/architecture/rules.json";
const BUSINESS_RULES = "docs/product/business-rules.md";
const CORE_RULE = { id: "AR-1", description: "Core is pure", from: ["src/core/**"], forbid_paths: ["src/adapters/**"] };
const writeRules = (root, rules) => writeFileSync(path.join(root, RULES_FILE), `${JSON.stringify({ rules }, null, 2)}\n`);
const baselineText = (root) => readFileSync(path.join(root, PATHS.baseline), "utf8");
const needsAck = (...patterns) => (e) => e.code === "APPROVAL_NEEDS_ACK" && [/--ack/, ...patterns].every((p) => p.test(e.message));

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
  const { body_sha256: bodyHash, ...fr1 } = baseline.ids["FR-1"];
  assert.deepEqual(fr1, { title: "Triage alerts", status: "accepted", cr: "CR-0001", version: "1.0.0" });
  assert.match(bodyHash, /^[0-9a-f]{64}$/, "each ID stores a hash of its body");
  assert.equal(baseline.ids["NFR-1"].cr, "CR-0001");
  assert.ok(baseline.history.at(-1).ids.added.includes("FR-1"));

  const cr = createChange(root, gov, { title: "Enrich", type: "feature", scope: ["src/**"], affects: ["FR-1"], introduces: ["FR-2"] });
  writePrd(root, `${prd(root)}\n#### FR-2: Enrich alerts\n\nWith threat intel.\n`);
  approveChange(root, gov, cr.id, { by: "Owner", validate: validate(root, gov) });
  const after = loadBaseline(root);
  assert.deepEqual(after.history.at(-1).ids, { added: ["FR-2"], changed: [], removed: [], rewritten: [] });
  assert.deepEqual({ ...after.ids["FR-2"], body_sha256: null }, { title: "Enrich alerts", status: "accepted", cr: "CR-0002", version: "1.1.0", body_sha256: null });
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

  // Declared in affects, a new title is still an attention item: the human acknowledges it.
  const declared = createChange(root, gov, { title: "Retitle FR-1", type: "feature", scope: ["src/**"], affects: ["FR-1"] });
  assert.throws(() => approveChange(root, gov, declared.id, { by: "Owner" }), needsAck(/FR-1/, /title/, /Close alerts automatically/));
  assert.equal(findChange(root, gov, declared.id).state, "proposed");
  approveChange(root, gov, declared.id, { by: "Owner", ack: true });
  const b = loadBaseline(root);
  assert.deepEqual(b.history.at(-1).ids.changed, ["FR-1"]);
  assert.equal(b.ids["FR-1"].title, "Close alerts automatically");

  // For a bullet-style item the title is the whole statement (the bullet sits in FR-1's section, so FR-1 is affected too).
  const bullet = createChange(root, gov, { title: "Relax NFR-1", type: "feature", scope: ["src/**"], affects: ["FR-1", "NFR-1"] });
  writePrd(root, prd(root).replace("p95 under 2 s.", "p95 under 20 s."));
  assert.throws(() => approveChange(root, gov, bullet.id, { by: "Owner" }), needsAck(/NFR-1/, /title/, /p95 under 20 s./));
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
  assert.deepEqual(b.history.at(-1).ids, { added: ["FR-2"], changed: [], removed: [], rewritten: [], seeded: true });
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
  closeChange(root, gov, done.id, { by: "Owner", met: ["all"] });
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

test("patch CR: approvable without a baseline change (no version bump) but never without a scope", () => {
  const { root, gov } = accepted();
  const before = baselineText(root);
  const unscoped = createChange(root, gov, { title: "Fix triage defect", type: "patch" });
  assert.throws(() => approveChange(root, gov, unscoped.id, { by: "Owner" }), { code: "CR_SCOPE_MISSING" });
  rejectChange(root, gov, unscoped.id, { by: "Owner" });

  const patch = createChange(root, gov, { title: "Fix triage defect, scoped", type: "patch", scope: ["src/triage/**"] });
  const approved = approveChange(root, gov, patch.id, { by: "Owner" });
  assert.equal(approved.state, "approved");
  assert.equal(approved.meta.approved_by, "Owner");
  assert.equal(approved.meta.baseline_after, "1.0.0", "the baseline version does not move");
  assert.deepEqual([approved.meta.accepted_files ?? []].flat(), []);
  assert.equal(baselineText(root), before, "baseline.json is untouched: nothing normative changed");
});

test("ID_REWRITTEN_WITHOUT_AFFECTS: an item's body cannot change outside affects; inside it is recorded and needs --ack", () => {
  const { root, gov } = accepted();
  const silent = createChange(root, gov, { title: "Reword", type: "feature", scope: ["src/**"] });
  writePrd(root, prd(root).replace("Analysts triage.", "Alerts close themselves without review."));
  assert.throws(() => approveChange(root, gov, silent.id, { by: "Owner" }), { code: "ID_REWRITTEN_WITHOUT_AFFECTS" });
  assert.equal(loadBaseline(root).version, "1.0.0");
  rejectChange(root, gov, silent.id, { by: "Owner" });

  const declared = createChange(root, gov, { title: "Reword FR-1", type: "feature", scope: ["src/**"], affects: ["FR-1"] });
  const before = baselineText(root);
  assert.throws(() => approveChange(root, gov, declared.id, { by: "Owner" }), needsAck(/FR-1/));
  assert.equal(baselineText(root), before, "nothing written without the acknowledgement");
  assert.equal(findChange(root, gov, declared.id).state, "proposed");
  const approved = approveChange(root, gov, declared.id, { by: "Owner", ack: true });
  assert.deepEqual(approved.digest.ids.rewritten, ["FR-1"]);
  const b = loadBaseline(root);
  assert.deepEqual(b.history.at(-1).ids, { added: [], changed: [], removed: [], rewritten: ["FR-1"] });
  assert.equal(b.ids["NFR-1"].body_sha256, JSON.parse(before).ids["NFR-1"].body_sha256, "untouched items keep their hash");
  assert.notEqual(b.ids["FR-1"].body_sha256, JSON.parse(before).ids["FR-1"].body_sha256);
});

test("a status change alone (superseded, deprecated) is not a rewrite", () => {
  const { root, gov } = accepted();
  const cr = createChange(root, gov, { title: "Deprecate BR-1", type: "feature", scope: ["src/**"] });
  const file = path.join(root, BUSINESS_RULES);
  const text = readFileSync(file, "utf8");
  assert.ok(text.includes("- Status: accepted"));
  writeFileSync(file, text.replace("## BR-1: Validate before incident\n- Status: accepted", "## BR-1: Validate before incident\n- Status: deprecated"));
  approveChange(root, gov, cr.id, { by: "Owner" });
  assert.deepEqual(loadBaseline(root).history.at(-1).ids, { added: [], changed: ["BR-1"], removed: [], rewritten: [] });
});

test("a registry without body hashes (older agd) is seeded lazily, then enforced", () => {
  const { root, gov } = accepted();
  const file = path.join(root, PATHS.baseline);
  const legacy = JSON.parse(readFileSync(file, "utf8"));
  for (const entry of Object.values(legacy.ids)) delete entry.body_sha256;
  writeFileSync(file, JSON.stringify(legacy, null, 2));
  git(root, "commit", "-qam", "registry without body hashes");

  const first = createChange(root, gov, { title: "Reword once", type: "feature", scope: ["src/**"] });
  writePrd(root, prd(root).replace("Analysts triage.", "Analysts triage every alert."));
  approveChange(root, gov, first.id, { by: "Owner" });
  const seeded = loadBaseline(root);
  assert.deepEqual(seeded.history.at(-1).ids, { added: [], changed: [], removed: [], rewritten: [], hashes_seeded: true });
  for (const id of ["FR-1", "NFR-1", "BR-1"]) assert.match(seeded.ids[id].body_sha256, /^[0-9a-f]{64}$/);

  const second = createChange(root, gov, { title: "Reword twice", type: "feature", scope: ["src/**"] });
  writePrd(root, prd(root).replace("Analysts triage every alert.", "Nobody triages."));
  assert.throws(() => approveChange(root, gov, second.id, { by: "Owner" }), { code: "ID_REWRITTEN_WITHOUT_AFFECTS" });
});

test("architecture rules: a new rule passes; an added except, a changed or a removed rule need --ack", () => {
  const { root, gov } = accepted();
  const add = createChange(root, gov, { title: "Core is pure", type: "structural", scope: ["src/**"] });
  writeRules(root, [CORE_RULE]);
  const added = approveChange(root, gov, add.id, { by: "Owner" });
  assert.deepEqual(added.digest.rules.added, ["AR-1"]);
  assert.deepEqual(added.digest.attention, []);
  assert.deepEqual(loadBaseline(root).rules["AR-1"].except, []);

  const hole = createChange(root, gov, { title: "Legacy importer exception", type: "feature", scope: ["src/**"] });
  writeRules(root, [{ ...CORE_RULE, except: ["src/core/legacy.py"] }]);
  const before = baselineText(root);
  assert.throws(() => approveChange(root, gov, hole.id, { by: "Owner" }), needsAck(/AR-1/, /src\/core\/legacy\.py/));
  assert.equal(baselineText(root), before);
  approveChange(root, gov, hole.id, { by: "Owner", ack: true });
  const b = loadBaseline(root);
  assert.deepEqual(b.history.at(-1).rules, { added: [], removed: [], changed: [], except_added: [{ rule: "AR-1", pattern: "src/core/legacy.py" }] });
  assert.deepEqual(b.rules["AR-1"].except, ["src/core/legacy.py"]);

  const weaker = createChange(root, gov, { title: "Allow adapters", type: "structural", scope: ["src/**"] });
  writeRules(root, [{ ...CORE_RULE, except: ["src/core/legacy.py"], forbid_paths: ["src/adapters/db/**"] }]);
  assert.throws(() => approveChange(root, gov, weaker.id, { by: "Owner" }), needsAck(/AR-1/, /changed/));
  rejectChange(root, gov, weaker.id, { by: "Owner" });

  const drop = createChange(root, gov, { title: "Drop the rule", type: "structural", scope: ["src/**"] });
  writeRules(root, []);
  assert.throws(() => approveChange(root, gov, drop.id, { by: "Owner" }), needsAck(/AR-1/, /removed/));
});

test("promotion computes the same digest from the drafts and needs --ack before it writes anything", () => {
  const { root, gov } = accepted();
  const cr = createChange(root, gov, { title: "Reword via draft", type: "feature", scope: ["src/**"], affects: ["FR-1"] });
  const { draft } = draftFile(root, gov, cr.id, PRD);
  writeFileSync(path.join(root, draft), prd(root).replace("Analysts triage.", "Analysts triage within one hour."));
  const approved = approveChange(root, gov, cr.id, { by: "Owner" });
  assert.deepEqual(approved.digest.ids.rewritten, ["FR-1"], "the approval already shows what the drafts change");
  const docsBefore = prd(root);
  assert.throws(() => promoteChange(root, gov, cr.id, { by: "Owner" }), needsAck(/FR-1/));
  assert.equal(prd(root), docsBefore, "docs untouched");
  assert.equal(loadBaseline(root).version, "1.0.0");
  const r = promoteChange(root, gov, cr.id, { by: "Owner", ack: true });
  assert.equal(r.version, "1.1.0");
  assert.deepEqual(loadBaseline(root).history.at(-1).ids.rewritten, ["FR-1"]);
  assert.match(prd(root), /within one hour/);
});

test("CLI: change digest lists what an approval would accept without approving; approve needs --ack", () => {
  const { root, gov } = accepted();
  const cr = createChange(root, gov, { title: "Enrich and reword", type: "feature", scope: ["src/**"], affects: ["FR-1"], introduces: ["FR-2"] });
  writePrd(root, `${prd(root).replace("Analysts triage.", "Analysts triage within one hour.")}\n#### FR-2: Enrich alerts\n\nWith threat intel.\n`);
  writeRules(root, [{ ...CORE_RULE, except: ["src/core/legacy.py"] }]);
  const before = baselineText(root);
  const run = (...args) => execFileSync("node", [CLI, ...args], { cwd: root, encoding: "utf8", stdio: "pipe" });
  const digest = run("change", "digest", cr.id);
  assert.match(digest, /added: FR-2/);
  assert.match(digest, /rewritten: FR-1/);
  assert.match(digest, /rules added: AR-1/);
  assert.match(digest, /except added: AR-1 src\/core\/legacy\.py/);
  assert.ok(digest.includes(PRD) && digest.includes(RULES_FILE), "normative files are listed");
  assert.match(digest, /Attention \(2\)[^\n]*--ack[^\n]*\n  ! FR-1[^\n]*\n  ! AR-1/);
  assert.equal(run("change", "digest", cr.id), digest, "deterministic");
  assert.equal(baselineText(root), before, "read-only");
  assert.equal(findChange(root, gov, cr.id).state, "proposed");

  assert.throws(() => run("change", "approve", cr.id, "--by", "Owner"), (e) => /rewritten: FR-1/.test(e.stderr) && /--ack/.test(e.stderr));
  assert.equal(findChange(root, gov, cr.id).state, "proposed");
  const ok = run("change", "approve", cr.id, "--by", "Owner", "--ack");
  assert.match(ok, /rewritten: FR-1[\s\S]*approved by Owner/);
  assert.equal(loadBaseline(root).version, "1.1.0");
});

test("patch CR on a branch that already carries an approved design change does not re-accept its files", () => {
  const { root, gov } = accepted();
  git(root, "checkout", "-q", "-b", "cr/enrich");
  const feature = createChange(root, gov, { title: "Enrich", type: "feature", scope: ["src/**"], introduces: ["FR-2"] });
  writePrd(root, `${prd(root)}\n#### FR-2: Enrich alerts\n\nWith threat intel.\n`);
  approveChange(root, gov, feature.id, { by: "Owner" });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "design: enrich");
  const before = baselineText(root);
  const patch = createChange(root, gov, { title: "Fix triage defect", type: "patch", scope: ["src/triage/**"] });
  assert.match(renderDigest(changeDigest(root, gov, patch.id)), /Normative files accepted \(0\)/);
  const approved = approveChange(root, gov, patch.id, { by: "Owner" });
  assert.deepEqual([approved.meta.accepted_files ?? []].flat(), [], "the files of the earlier approval are already accepted");
  assert.equal(approved.meta.baseline_after, "1.1.0");
  assert.equal(baselineText(root), before, "no version bump");

  // A later edit to an accepted file still differs from its fingerprint and is taken.
  const next = createChange(root, gov, { title: "More", type: "feature", scope: ["src/**"], introduces: ["FR-3"] });
  writePrd(root, `${prd(root)}\n#### FR-3: More\n\nMore.\n`);
  assert.deepEqual([approveChange(root, gov, next.id, { by: "Owner" }).meta.accepted_files].flat(), [PRD]);
});

test("open questions block approval and promotion until the list is empty", () => {
  const { root, gov } = accepted();
  const cr = createChange(root, gov, { title: "Enrich", type: "feature", scope: ["src/**"], introduces: ["FR-2"] });
  const text = readFileSync(cr.file, "utf8");
  assert.match(text, /^open_questions: \[\]\s+# .+$/m, "the template carries an empty list and a one-line comment");
  assert.deepEqual(findChange(root, gov, cr.id).meta.open_questions, []);
  writePrd(root, `${prd(root)}\n#### FR-2: Enrich alerts\n\nWith threat intel.\n`);
  writeFileSync(cr.file, text.replace(/^open_questions:.*$/m, 'open_questions:\n  - "Which feed is the source of truth?"\n  - "Is 200 ms a hard limit?"'));
  const before = baselineText(root);
  assert.throws(() => approveChange(root, gov, cr.id, { by: "Owner" }), (e) => e.code === "CR_OPEN_QUESTIONS" && /CR_OPEN_QUESTIONS/.test(e.message) && /Which feed/.test(e.message) && /200 ms/.test(e.message));
  assert.equal(baselineText(root), before);
  const warning = verifyProject(root, gov).report.warnings.find((w) => w.code === "CR_OPEN_QUESTIONS");
  assert.match(warning.message, new RegExp(`${cr.id}.*2 open question`));
  writeFileSync(cr.file, text);
  assert.ok(!verifyProject(root, gov).report.warnings.some((w) => w.code === "CR_OPEN_QUESTIONS"));
  assert.equal(approveChange(root, gov, cr.id, { by: "Owner" }).state, "approved");

  const drafted = createChange(root, gov, { title: "Drafted", type: "feature", scope: ["src/**"], introduces: ["FR-3"], ac: "FR-3" });
  const { draft } = draftFile(root, gov, drafted.id, PRD);
  appendFileSync(path.join(root, draft), "\n#### FR-3: Drafted thing\n");
  const approved = approveChange(root, gov, drafted.id, { by: "Owner" });
  writeFileSync(approved.file, readFileSync(approved.file, "utf8").replace(/^open_questions:.*$/m, 'open_questions: ["Raised after approval?"]'));
  assert.throws(() => promoteChange(root, gov, drafted.id, { by: "Owner" }), { code: "CR_OPEN_QUESTIONS" });
});

test("verify warns about proposed CRs that cannot be approved yet: malformed or missing criteria, missing scope", () => {
  const { root, gov } = accepted();
  const codes = (id) => verifyProject(root, gov).report.warnings.filter((w) => w.message.includes(id)).map((w) => w.code).sort();
  const bare = createBare(root, gov, { title: "Bare feature", type: "feature" });
  assert.deepEqual(codes(bare.id), ["CR_ACCEPTANCE_MISSING", "CR_SCOPE_MISSING"]);
  const patch = createBare(root, gov, { title: "Bare patch", type: "patch", scope: ["src/**"] });
  assert.deepEqual(codes(patch.id), [], "a patch needs no criteria");
  const ok = createChange(root, gov, { title: "Complete", type: "feature", scope: ["src/**"] });
  assert.deepEqual(codes(ok.id), []);
  writeFileSync(ok.file, readFileSync(ok.file, "utf8").replace("## 7. Verification plan", "- The alert is enriched\n\n## 7. Verification plan"));
  assert.deepEqual(codes(ok.id), ["CR_ACCEPTANCE_MALFORMED"]);
  assert.match(verifyProject(root, gov).report.warnings.find((w) => w.code === "CR_ACCEPTANCE_MALFORMED").message, /line \d+/);
  assert.deepEqual(verifyProject(root, gov).report.errors, [], "warnings only: the change request is still being written");
  const lenient = { ...gov, change_control: { ...gov.change_control, require_acceptance: false, require_scope: false } };
  assert.ok(!verifyProject(root, lenient).report.warnings.some((w) => /^CR_(ACCEPTANCE|SCOPE)_/.test(w.code)));
});

test("digest shows the review verdict, marks it stale, and changes required needs --ack", () => {
  const { root, gov } = accepted();
  const cr = createChange(root, gov, { title: "Enrich", type: "feature", scope: ["src/**"], introduces: ["FR-2"] });
  writePrd(root, `${prd(root)}\n#### FR-2: Enrich alerts\n\nWith threat intel.\n`);
  const review = path.join(cr.dir, "review.md");
  const digest = () => changeDigest(root, gov, cr.id);
  assert.equal(digest().review, null);
  assert.doesNotMatch(renderDigest(digest()), /review: /, "no review file, no review line");
  const { stamp } = digest();
  assert.match(stamp, /^[0-9a-f]{12}$/);
  assert.ok(renderDigest(digest()).includes(`Reviewed: ${stamp}`), "the digest prints the line a reviewer copies");

  writeFileSync(review, "# Review\n\nLooks fine.\n");
  assert.match(renderDigest(digest()), /review: unreadable verdict/);
  assert.deepEqual(digest().attention, [], "an unreadable verdict does not block");

  writeFileSync(review, `# Review\n\nReviewed: ${stamp}\nVerdict: ready for human approval\n`);
  assert.match(renderDigest(digest()), /review: ready for human approval \(/);
  assert.doesNotMatch(renderDigest(digest()), /stale/);
  assert.deepEqual(digest().attention, []);
  writePrd(root, `${prd(root)}\nMore detail added after the review.\n`);
  assert.match(renderDigest(digest()), /review: ready for human approval, stale \(/);

  // Without a stamp the file times decide: a review older than an accepted file is stale.
  writeFileSync(review, "# Review\n\nVerdict: ready for human approval\n");
  utimesSync(review, new Date("2020-01-01"), new Date("2020-01-01"));
  assert.match(renderDigest(digest()), /, stale \(/);
  utimesSync(review, new Date("2099-01-01"), new Date("2099-01-01"));
  assert.doesNotMatch(renderDigest(digest()), /stale/);

  writeFileSync(review, "# Review\n\n- blocker: FR-2 is not testable.\n\nVerdict: changes required\n");
  assert.match(renderDigest(digest()), /review: changes required/);
  assert.equal(digest().attention.length, 1);
  assert.throws(() => approveChange(root, gov, cr.id, { by: "Owner" }), needsAck(/changes required/));
  assert.equal(approveChange(root, gov, cr.id, { by: "Owner", ack: true }).state, "approved");
  assert.match(readFileSync(path.resolve("harness/opencode/agents/agd-reviewer.md"), "utf8"), /Verdict: changes required/);
});
