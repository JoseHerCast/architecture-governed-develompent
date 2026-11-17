import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_GOVERNANCE } from "../../tools/agd/lib/config.mjs";
import { renderContext, searchItems, selectItems } from "../../tools/agd/lib/context.mjs";
import { buildIndex, parseMarkdownItems } from "../../tools/agd/lib/docs.mjs";
import { parseFrontmatter, setFrontmatterFields } from "../../tools/agd/lib/frontmatter.mjs";
import { verifyProject } from "../../tools/agd/lib/verify.mjs";

test("front matter subset", () => {
  const { data, body } = parseFrontmatter("---\nid: CR-0001\ntitle: \"Hello: world\"\naffects: [FR-001, BR-002]\nlist:\n  - a\n  - b\nempty:\nnothing: null\nflag: true\n---\n# Body\n");
  assert.deepEqual(data, { id: "CR-0001", title: "Hello: world", affects: ["FR-001", "BR-002"], list: ["a", "b"], empty: null, nothing: null, flag: true });
  assert.equal(body, "# Body\n");
  assert.throws(() => parseFrontmatter("---\n{bad}\n---\n"), /unsupported front matter/);
  const updated = setFrontmatterFields("---\nid: X\nlist:\n  - a\nstatus: proposed\n---\nbody", { status: "approved", list: ["b", "c"], by: "Jo Doe" });
  assert.deepEqual(parseFrontmatter(updated).data, { id: "X", list: ["b", "c"], status: "approved", by: "Jo Doe" });
  assert.ok(updated.endsWith("body"));
});

test("markdown items with metadata and references", () => {
  const items = parseMarkdownItems("r.md", "# Title\n\n## FR-001: First\n- **Status:** accepted\n- Rules: BR-001\n\nText\n\n### Details\nmore ADR-0002\n\n## FR-002 — Second\n- Status: superseded\n- Superseded-by: FR-003\n");
  assert.equal(items.length, 2);
  assert.deepEqual(items[0].refs.sort(), ["ADR-0002", "BR-001"]);
  assert.equal(items[0].status, "accepted");
  assert.equal(items[1].status, "superseded");
  assert.deepEqual(items[1].supersededBy, ["FR-003"]);
  assert.equal(items[0].line, 3);
});

function fixture(files) {
  const root = mkdtempSync(path.join(os.tmpdir(), "agd-docs-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), content);
  }
  return root;
}

const BASE = {
  ".engineering/governance.json": "{}",
  ".engineering/baseline.json": '{"schema_version":1,"version":"1.0.0","status":"accepted","history":[]}',
  ".engineering/policy/engineering-policy.md": "policy",
  "docs/product/business-rules.md": "## BR-001: Validate before incident\n- Status: accepted\n",
  "docs/product/non-functional.md": "## NFR-001: p95 < 2s\n",
  "docs/architecture/architecture.md": "# Arch\nUses ADR-0001.\n",
  "docs/architecture/components.json": '{"components":[{"id":"alerts","paths":["src/alerts/**"],"refs":["FR-001"]}]}',
  "docs/architecture/adr/ADR-0001-hexagonal.md": "---\nid: ADR-0001\ntitle: Hexagonal\nstatus: superseded\nsuperseded_by: ADR-0002\n---\nOld\n",
  "docs/architecture/adr/ADR-0002-hexagonal-v2.md": "---\nid: ADR-0002\ntitle: Hexagonal v2\nstatus: accepted\nsupersedes: [ADR-0001]\n---\nNew, applies to FR-001\n",
};

test("index, supersession redirect and context rendering", () => {
  const root = fixture({ ...BASE, "docs/product/requirements.md": "## FR-001: Triage alerts\n- Status: accepted\n- Rules: BR-001\n- Decisions: ADR-0002\n\nAnalysts triage enriched alerts.\n" });
  const index = buildIndex(root, DEFAULT_GOVERNANCE);
  assert.deepEqual(index.errors, []);
  assert.equal(index.items.size, 5);
  const { selected, redirected } = selectItems(index, ["ADR-0001"]);
  assert.deepEqual(redirected[0], { from: "ADR-0001", status: "superseded", to: ["ADR-0002"] });
  assert.ok(selected.some((s) => s.item.id === "ADR-0002"));
  assert.equal(searchItems(index, "triage enriched alerts")[0].item.id, "FR-001");
  const ctx = renderContext(root, DEFAULT_GOVERNANCE, index, { paths: ["src/alerts/x.py"] });
  assert.match(ctx, /FR-001/);
  assert.match(ctx, /BR-001/, "one hop of references is included");
  assert.doesNotMatch(ctx, /<!-- ADR-0001/, "superseded ADR is not served as context");
  const { report } = verifyProject(root, DEFAULT_GOVERNANCE);
  assert.deepEqual(report.errors, []);
});

test("verify catches stale, unknown and duplicate references", () => {
  const root = fixture({
    ...BASE,
    "docs/product/requirements.md":
      "## FR-001: Uses old ADR\n- Decisions: ADR-0001\n\n## FR-002: Unknown\nSee BR-999.\n\n## FR-001: Duplicate\n\n## FR-003: Bad\n- Status: superseded\n",
  });
  const { report } = verifyProject(root, DEFAULT_GOVERNANCE);
  const codes = report.errors.map((e) => e.code).sort();
  assert.ok(codes.includes("STALE_REF"), codes.join());
  assert.ok(codes.includes("UNKNOWN_REF"));
  assert.ok(codes.includes("DUPLICATE_ID"));
  assert.ok(codes.includes("SUPERSEDED_WITHOUT_SUCCESSOR"));
});

test("BMAD PRD format is indexed; working notes are not", () => {
  const root = fixture({
    ...BASE,
    "docs/design/prd/prd.md": "---\ntitle: PRD\nstatus: final\n---\n## 4. Features\n### 4.1 Triage\n**Functional Requirements:**\n\n#### FR-1: Analyst triages an alert\n\nAnalyst can triage. Realizes UJ-1. Constrained by BR-001.\n\n#### FR-2: Enrichment\n\nSee FR-1 and NFR-1.\n\n## 8. Cross-Cutting NFRs\n- **NFR-1**: p95 enrichment under 2 s.\n- **NFR-2** — Audit every triage decision.\n",
    "docs/product/requirements.md": "## FR-001: Legacy hand-written requirement\n",
    "docs/design/prd/review-adversarial.md": "#### FR-1: quoted in a review, must not duplicate\n",
    "docs/design/architecture/.memlog.md": "## FR-2: decision log mention\n",
  });
  const index = buildIndex(root, DEFAULT_GOVERNANCE);
  assert.deepEqual(index.errors, []);
  for (const id of ["FR-1", "FR-2", "NFR-1", "NFR-2", "BR-001", "ADR-0002"]) assert.ok(index.items.has(id), id);
  assert.equal(index.items.get("NFR-2").title, "Audit every triage decision.");
  assert.deepEqual(index.items.get("FR-2").refs.sort(), ["FR-1", "NFR-1"]);
  assert.ok(!index.sources.some((s) => s.includes("review-") || s.includes("memlog")));
  const { report } = verifyProject(root, DEFAULT_GOVERNANCE);
  assert.deepEqual(report.errors, []);
});

test("context and preflight label text that differs from the accepted fingerprints as UNAPPROVED", async () => {
  const { renderPreflight } = await import("../../tools/agd/lib/context.mjs");
  const { bodyHash } = await import("../../tools/agd/lib/docs.mjs");
  const { fileSha256 } = await import("../../tools/agd/lib/util.mjs");
  const REQ = "docs/product/requirements.md";
  const RULES = "docs/product/business-rules.md";
  const root = fixture({ ...BASE, [REQ]: "## FR-001: Triage alerts\n- Status: accepted\n- Rules: BR-001\n\nAnalysts triage enriched alerts.\n" });
  const write = (rel, text) => writeFileSync(path.join(root, rel), text);
  const index = () => buildIndex(root, DEFAULT_GOVERNANCE);
  const nfr = index().items.get("NFR-001");
  const accept = (status) =>
    write(".engineering/baseline.json", JSON.stringify({
      schema_version: 1, version: "1.0.0", status,
      // NFR-001 was registered by an acceptance that did not take its file: its body hash is its fingerprint.
      ids: { "NFR-001": { title: nfr.title, status: nfr.status, body_sha256: bodyHash(nfr) } },
      history: [{ version: "1.0.0", change: "CR-0001", files: [REQ, RULES], sha256: { [REQ]: fileSha256(path.join(root, REQ)), [RULES]: fileSha256(path.join(root, RULES)) } }],
    }));
  accept("accepted");
  const context = () => renderContext(root, DEFAULT_GOVERNANCE, index(), { ids: ["FR-001", "BR-001", "NFR-001", "ADR-0002"] });
  const preflight = () => renderPreflight(root, DEFAULT_GOVERNANCE, index(), { request: "triage enriched alerts", ids: ["FR-001", "BR-001", "NFR-001", "ADR-0002"] });

  let ctx = context();
  assert.match(ctx, /<!-- FR-001 · requirement · accepted ·/);
  assert.match(ctx, /<!-- BR-001 · business-rule · accepted ·/);
  assert.match(ctx, /<!-- NFR-001 · non-functional · accepted ·/, "an item registered with its body hash is approved");
  assert.match(ctx, /<!-- ADR-0002 · decision · UNAPPROVED ·/, "no fingerprint while the baseline is accepted");
  assert.match(ctx.split("\n")[1], /^> ⚠ UNAPPROVED/, "one warning line at the top");
  assert.match(ctx.split("\n")[1], /ADR-0002-hexagonal-v2\.md/);

  write(RULES, "## BR-001: Validate before incident\n- Status: accepted\n\nAnd now also on Sundays.\n");
  ctx = context();
  assert.match(ctx, /<!-- BR-001 · business-rule · UNAPPROVED ·/);
  assert.match(ctx, /<!-- FR-001 · requirement · accepted ·/, "items in files matching their fingerprint are unchanged");
  let pre = preflight();
  assert.match(pre, /- BR-001 \[UNAPPROVED\] /);
  assert.match(pre, /- FR-001 \[accepted\] /);
  assert.match(pre.split("\n")[1], /^> ⚠ UNAPPROVED.*business-rules\.md/);

  mkdirSync(path.join(root, ".engineering/local"), { recursive: true });
  write(".engineering/local/design-window.json", JSON.stringify({ cr: "CR-0007", files: [RULES] }));
  assert.match(context(), /<!-- BR-001 · business-rule · UNAPPROVED \(pending CR-0007\) ·/);
  pre = preflight();
  assert.match(pre, /- BR-001 \[UNAPPROVED \(pending CR-0007\)\] /);
  assert.match(pre.split("\n")[1], /pending CR-0007/);

  accept("draft");
  ctx = context();
  assert.doesNotMatch(ctx, /UNAPPROVED/, "a draft baseline keeps today's output");
  assert.match(ctx, /<!-- BR-001 · business-rule · accepted ·/);
  assert.doesNotMatch(preflight(), /UNAPPROVED/);
});
