// Design window: a human opens it for one proposed CR; normative edits made inside it belong to that CR.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PATHS, loadBaseline, loadGovernance } from "../../tools/agd/lib/config.mjs";
import {
  approveChange,
  closeDesignWindow,
  createChange as createBare,
  designWindow,
  draftAdr,
  draftFile,
  findChange,
  openDesignWindow,
  recordDesignEdit,
  rejectChange,
} from "../../tools/agd/lib/changes.mjs";
import { renderPreflight } from "../../tools/agd/lib/context.mjs";
import { buildIndex } from "../../tools/agd/lib/docs.mjs";
import { evaluateEdit } from "../../tools/agd/lib/policy.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";

const CLI = path.resolve("tools/agd/agd.mjs");

/** Feature and structural change requests need an acceptance criterion to be approved; `ac` is the ID it cites. */
const createChange = (root, gov, { ac = "FR-1", ...opts }) =>
  createBare(root, gov, { acceptance: opts.type === "patch" ? [] : [{ ids: [ac], text: "Behaves as the baseline states." }], ...opts });
const PRD = "docs/design/prd/prd.md";
const RULES = "docs/product/business-rules.md";

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function project() {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-window-")), "repo");
  initProject(root, { name: "window", owners: ["@owner"] });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Tester");
  git(root, "config", "user.email", "t@example.com");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  return { root, gov: loadGovernance(root) };
}

const writePrd = (root, text) => {
  mkdirSync(path.join(root, "docs/design/prd"), { recursive: true });
  writeFileSync(path.join(root, PRD), text);
};

test("a design window opens only for a proposed CR, one at a time, and closes without approving", () => {
  const { root, gov } = project();
  assert.throws(() => openDesignWindow(root, gov, "CR-0042", { by: "Owner" }), { code: "CR_NOT_FOUND" });
  const a = createChange(root, gov, { title: "Enrich", type: "feature", scope: ["src/**"] });
  const b = createChange(root, gov, { title: "Other", type: "feature", scope: ["src/**"] });
  const w = openDesignWindow(root, gov, a.id, { by: "Owner" });
  assert.equal(w.cr, a.id);
  assert.deepEqual(w.files, []);
  assert.ok(existsSync(path.join(root, PATHS.designWindow)));
  assert.ok(PATHS.designWindow.startsWith(".engineering/"), "stored in the human-only area");
  assert.equal(openDesignWindow(root, gov, a.id, { by: "Owner" }).cr, a.id, "reopening the same CR is idempotent");
  assert.throws(() => openDesignWindow(root, gov, b.id, { by: "Owner" }), { code: "DESIGN_WINDOW_OPEN" });
  closeDesignWindow(root);
  assert.equal(designWindow(root), null);
  rejectChange(root, gov, b.id, { by: "Owner" });
  assert.throws(() => openDesignWindow(root, gov, b.id, { by: "Owner" }), /only for proposed/);
});

test("recorded edits are deduplicated and ignored without a window", () => {
  const { root, gov } = project();
  assert.equal(recordDesignEdit(root, PRD), null);
  const cr = createChange(root, gov, { title: "Enrich", type: "feature", scope: ["src/**"] });
  openDesignWindow(root, gov, cr.id, { by: "Owner" });
  recordDesignEdit(root, PRD);
  recordDesignEdit(root, "./" + PRD);
  recordDesignEdit(root, RULES);
  assert.deepEqual(designWindow(root).files, [PRD, RULES]);
});

test("approving the window's CR accepts only its recorded, changed files and closes the window", () => {
  const { root, gov } = project();
  const cr = createChange(root, gov, { title: "Initial baseline", type: "structural", scope: ["src/**"], introduces: ["FR-1"] });
  openDesignWindow(root, gov, cr.id, { by: "Owner" });
  writePrd(root, "#### FR-1: Triage alerts\n\nAnalysts triage.\n");
  recordDesignEdit(root, PRD);
  recordDesignEdit(root, "docs/design/never-written.md"); // allowed but never changed
  appendFileSync(path.join(root, RULES), "\n<!-- unrelated edit, not part of this CR -->\n");
  const approved = approveChange(root, gov, cr.id, { by: "Owner" });
  assert.deepEqual([approved.meta.accepted_files].flat(), [PRD]);
  assert.deepEqual(loadBaseline(root).history.at(-1).files, [PRD]);
  assert.equal(designWindow(root), null, "approval closes the window");
});

test("approving another CR while a window is open never takes the window's files", () => {
  const { root, gov } = project();
  const open = createChange(root, gov, { title: "Being designed", type: "feature", scope: ["src/**"] });
  const other = createChange(root, gov, { title: "Rules", type: "patch", scope: ["src/**"] });
  openDesignWindow(root, gov, open.id, { by: "Owner" });
  writePrd(root, "#### FR-1: Triage alerts\n\nAnalysts triage.\n");
  recordDesignEdit(root, PRD);
  appendFileSync(path.join(root, RULES), "\n## BR-1: Validate before incident\n- Status: accepted\n");
  const approved = approveChange(root, gov, other.id, { by: "Owner" });
  assert.deepEqual([approved.meta.accepted_files].flat(), [RULES]);
  assert.equal(designWindow(root).cr, open.id, "the other CR's window stays open");
});

test("rejecting the window's CR closes the window; the ledger still refuses an empty CR", () => {
  const { root, gov } = project();
  const base = createChange(root, gov, { title: "Initial baseline", type: "structural", scope: ["src/**"] });
  writePrd(root, "#### FR-1: Triage alerts\n\nAnalysts triage.\n");
  approveChange(root, gov, base.id, { by: "Owner" });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "baseline");
  const cr = createChange(root, gov, { title: "Nothing", type: "feature", scope: ["src/**"] });
  openDesignWindow(root, gov, cr.id, { by: "Owner" });
  appendFileSync(path.join(root, RULES), "\n<!-- unrelated -->\n");
  assert.throws(() => approveChange(root, gov, cr.id, { by: "Owner" }), { code: "CR_EMPTY" });
  assert.equal(designWindow(root).cr, cr.id, "a failed approval keeps the window");
  rejectChange(root, gov, cr.id, { by: "Owner", reason: "no design" });
  assert.equal(designWindow(root), null);
});

test("CLI: change design opens and --close closes the window; status shows it", () => {
  const { root, gov } = project();
  const cr = createChange(root, gov, { title: "Enrich", type: "feature", scope: ["src/**"] });
  const run = (...args) => execFileSync("node", [CLI, ...args], { cwd: root, encoding: "utf8", stdio: "pipe" });
  assert.match(run("change", "design", cr.id, "--by", "Owner"), new RegExp(`design window open for ${cr.id}`));
  recordDesignEdit(root, PRD);
  assert.match(run("status"), new RegExp(`Design window: ${cr.id}[\\s\\S]*${PRD}`));
  assert.match(run("change", "design", "--close"), /design window closed/);
  assert.match(run("status"), /Design window: none/);
});

test("one mechanism at a time: no drafts while a window is open; a CR with drafts and window files is not approved", () => {
  const { root, gov } = project();
  const cr = createChange(root, gov, { title: "Enrich", type: "feature", scope: ["src/**"], introduces: ["FR-1"] });
  const { draft } = draftFile(root, gov, cr.id, RULES); // drafted before the window was opened
  openDesignWindow(root, gov, cr.id, { by: "Owner" });
  const lock = readFileSync(path.join(cr.dir, "drafts.lock.json"), "utf8");
  assert.throws(() => draftFile(root, gov, cr.id, PRD), { code: "DESIGN_WINDOW_OPEN_USE_DOCS", message: /edit docs\/ directly/ });
  assert.throws(() => draftAdr(root, gov, cr.id, { title: "Ports and adapters" }), { code: "DESIGN_WINDOW_OPEN_USE_DOCS" });
  assert.deepEqual(findChange(root, gov, cr.id).drafts.filter((d) => d !== ".gitkeep"), [RULES], "no draft was written");
  assert.equal(readFileSync(path.join(cr.dir, "drafts.lock.json"), "utf8"), lock);

  writePrd(root, "#### FR-1: Triage alerts\n\nAnalysts triage.\n");
  recordDesignEdit(root, PRD);
  const baseline = readFileSync(path.join(root, PATHS.baseline), "utf8");
  assert.throws(() => approveChange(root, gov, cr.id, { by: "Owner" }), { code: "CR_MIXED_DRAFTS_AND_WINDOW", message: /remove the drafts/i });
  assert.equal(readFileSync(path.join(root, PATHS.baseline), "utf8"), baseline, "nothing written");
  assert.equal(findChange(root, gov, cr.id).state, "proposed");
  assert.equal(designWindow(root).cr, cr.id, "the window stays open");
  assert.ok(existsSync(path.join(root, draft)), "the draft is not lost");
});

test("tool messages lead with the design window instead of handing over to a design agent", () => {
  const { root, gov } = project();
  const preflight = renderPreflight(root, gov, buildIndex(root, gov), { request: "add enrichment", paths: [PRD] });
  assert.doesNotMatch(preflight, /design agent/i);
  assert.doesNotMatch(preflight, /only via change-request drafts/);
  assert.match(preflight, /change new/);
  assert.match(preflight, /!agd change design CR-XXXX/);
  const denied = evaluateEdit(gov, "docs/design/prd/prd.md", { agent: "gentle-ai-worker" }).message;
  assert.doesNotMatch(denied, /hand over to a design agent/);
  assert.match(denied, /!agd change design/);
  assert.doesNotMatch(readFileSync(path.resolve("harness/opencode/plugins/agd-guard.js"), "utf8"), /change request for a design agent/);
});

test("CLI: change new leads with the design window and hints at a missing scope", () => {
  const { root } = project();
  const run = (...args) => execFileSync("node", [CLI, ...args], { cwd: root, encoding: "utf8", stdio: "pipe" });
  const unscoped = run("change", "new", "Enrich alerts");
  assert.match(unscoped, /!agd change design CR-0001/);
  assert.match(unscoped, /no scope/i, "hint: the scope is required to approve");
  assert.doesNotMatch(unscoped.split("\n").slice(0, 2).join("\n"), /change draft/, "the window comes first");
  const scoped = run("change", "new", "Enrich more", "--scope", "src/**");
  assert.doesNotMatch(scoped, /no scope/i);
});
