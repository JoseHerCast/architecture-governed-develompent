// User journeys (UJ-n) and architecture spine decisions (AD-n) as baseline items; context size limits.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_GOVERNANCE, loadBaseline, loadGovernance } from "../../tools/agd/lib/config.mjs";
import { approveChange, createChange, parseAcceptance } from "../../tools/agd/lib/changes.mjs";
import { renderContext } from "../../tools/agd/lib/context.mjs";
import { buildIndex, parseMarkdownItems } from "../../tools/agd/lib/docs.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { verifyProject } from "../../tools/agd/lib/verify.mjs";

function fixture(files) {
  const root = mkdtempSync(path.join(os.tmpdir(), "agd-kinds-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), content);
  }
  return root;
}

const BASE = {
  ".engineering/governance.json": "{}",
  ".engineering/baseline.json": '{"schema_version":1,"version":"1.0.0","status":"draft","history":[]}',
  ".engineering/policy/engineering-policy.md": "policy",
};

test("UJ-n and AD-n are indexed as baseline items, in heading and bold-bullet form", () => {
  const items = parseMarkdownItems("x.md", "### UJ-1: Analyst triages an alert\n\nSteps. Realized by FR-1.\n\n- **UJ-2**: Lead reviews the queue\n\n## AD-1 — Hexagonal core\n- Status: accepted\n\n- **AD-2**: One database per service\n");
  assert.deepEqual(items.map((i) => `${i.id}:${i.kind}`), ["UJ-1:user-journey", "UJ-2:user-journey", "AD-1:spine-decision", "AD-2:spine-decision"]);
  assert.equal(items[0].title, "Analyst triages an alert");
  assert.ok(items[0].refs.includes("FR-1"));

  const root = fixture({
    ...BASE,
    "docs/design/prd/prd.md": "#### FR-1: Triage\n\nRealizes UJ-1, shaped by AD-1 and ADR-0001.\n\n### UJ-1: Analyst triages an alert\n\nSteps.\n",
    "docs/design/architecture/spine.md": "## AD-1: Hexagonal core\n\nPorts and adapters.\n",
    "docs/architecture/adr/ADR-0001-x.md": "---\nid: ADR-0001\ntitle: X\nstatus: accepted\n---\nBody\n",
  });
  const index = buildIndex(root, DEFAULT_GOVERNANCE);
  assert.deepEqual(index.errors, []);
  assert.deepEqual(index.items.get("FR-1").refs.sort(), ["AD-1", "ADR-0001", "UJ-1"]);
  assert.equal(index.items.get("ADR-0001").kind, "decision", "AD- does not swallow ADR-");
  const ctx = renderContext(root, DEFAULT_GOVERNANCE, index, { ids: ["UJ-1"] });
  assert.match(ctx, /<!-- UJ-1 · user-journey · /);
  assert.doesNotMatch(ctx, /Not found in the baseline/);
  assert.deepEqual(verifyProject(root, DEFAULT_GOVERNANCE).report.errors, []);
});

test("an unknown UJ/AD reference is an error only once the project defines items of that kind", () => {
  const prd = "#### FR-1: Triage\n\nRealizes UJ-9.\n";
  const none = fixture({ ...BASE, "docs/design/prd/prd.md": prd });
  assert.deepEqual(verifyProject(none, DEFAULT_GOVERNANCE).report.errors, [], "journeys kept in a form the index does not read stay unchecked");
  const some = fixture({ ...BASE, "docs/design/prd/prd.md": `${prd}\n### UJ-1: Analyst triages\n` });
  assert.deepEqual(verifyProject(some, DEFAULT_GOVERNANCE).report.errors.map((e) => `${e.code}:${/UJ-\d+/.exec(e.message)[0]}`), ["UNKNOWN_REF:UJ-9"]);
});

test("UJ and AD items can be introduced, cited by acceptance criteria, and are tracked by the ledger", () => {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-kinds-")), "repo");
  initProject(root, { name: "kinds", owners: ["@owner"], bmad: false });
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Tester");
  git("config", "user.email", "t@example.com");
  git("add", "-A");
  git("commit", "-qm", "init");
  const gov = loadGovernance(root);
  assert.deepEqual(parseAcceptance("## Acceptance criteria\n- AC-1 [UJ-1, AD-1]: The journey works.\n").problems, []);
  const cr = createChange(root, gov, { title: "Journeys", type: "structural", scope: ["src/**"], introduces: ["UJ-1", "AD-1"], acceptance: [{ ids: ["UJ-1", "AD-1"], text: "The journey works on the spine." }] });
  appendFileSync(path.join(root, "docs/product/requirements.md"), "\n## UJ-1: Analyst triages an alert\n- Status: accepted\n\n## AD-1: Hexagonal core\n- Status: accepted\n");
  const approved = approveChange(root, gov, cr.id, { by: "Owner" });
  assert.deepEqual((approved.warnings ?? []).filter((w) => w.code === "ID_NOT_INTRODUCED" && /UJ-|AD-\d/.test(w.message)), []);
  const ids = loadBaseline(root).ids;
  assert.equal(ids["UJ-1"].cr, cr.id);
  assert.equal(ids["AD-1"].title, "Hexagonal core");
});

const item = (id, chars) => `## ${id}: Item ${id}\n\n${"x".repeat(chars)}\n`;

test("context names the items it omits for size and never omits an explicitly requested one", () => {
  const root = fixture({
    ...BASE,
    "docs/product/requirements.md": `## FR-1: Main\n\nSee BR-1, BR-2 and BR-3.\n${"y".repeat(300)}\n\n${item("FR-2", 300)}`,
    "docs/product/business-rules.md": [item("BR-1", 300), item("BR-2", 300), item("BR-3", 300)].join("\n"),
  });
  const index = buildIndex(root, DEFAULT_GOVERNANCE);
  const render = (ids, maxChars) => renderContext(root, DEFAULT_GOVERNANCE, index, { ids, maxChars });

  let ctx = render(["FR-1"], 1100);
  assert.match(ctx, /<!-- FR-1 · /);
  assert.match(ctx, /<!-- BR-1 · /);
  assert.doesNotMatch(ctx, /<!-- BR-2 · |<!-- BR-3 · /);
  assert.match(ctx, /> Omitted for size \(2\): BR-2, BR-3\. Request them explicitly by id\./);

  // Explicit items are printed even when they alone exceed the limit; related items go first.
  ctx = render(["FR-1", "FR-2", "BR-3"], 600);
  for (const id of ["FR-1", "FR-2", "BR-3"]) assert.match(ctx, new RegExp(`<!-- ${id} · `), id);
  assert.match(ctx, /> The explicitly requested items exceed the size limit \(600 characters\); they are printed in full\./);
  assert.match(ctx, /> Omitted for size \(2\): BR-1, BR-2\./);

  ctx = render(["FR-1"], 24000);
  assert.doesNotMatch(ctx, /Omitted for size|exceed the size limit/);
});
