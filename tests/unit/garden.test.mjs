// The gardener: `agd garden` aggregates the mistakes agd already records, per component, and suggests the rung
// of the correction ladder that would turn each recurring mistake into a rule. Read-only and deterministic.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_GOVERNANCE, PATHS, loadBaseline, loadGovernance, parseGovernance } from "../../tools/agd/lib/config.mjs";
import { approveChange, createChange } from "../../tools/agd/lib/changes.mjs";
import { DEFAULT_SUPPRESSION_PATTERNS, SIGNALS, gardenReport, renderGarden, suppressionsInDiff } from "../../tools/agd/lib/garden.mjs";
import { classifyAgd, evaluateShell } from "../../tools/agd/lib/policy.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { readJsonc, writeJson } from "../../tools/agd/lib/util.mjs";
import { verifyDiff, verifyProject } from "../../tools/agd/lib/verify.mjs";

const CLI = path.resolve("tools/agd/agd.mjs");
const DAY = 86400e3;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

const write = (root, rel, text) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const jsonl = (root, rel, entries) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  appendFileSync(path.join(root, rel), entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
};
const commit = (root, message) => {
  git(root, "add", "-A");
  git(root, "commit", "-qm", message);
};
const cli = (root, ...args) => {
  const home = mkdtempSync(path.join(os.tmpdir(), "agd-garden-home-"));
  return spawnSync(process.execPath, [CLI, ...args, "--cwd", root], { encoding: "utf8", env: { ...process.env, AGD_HOME: home, AGD_STATE_DIR: home } });
};

function project({ bmad = false } = {}) {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-garden-")), "repo");
  initProject(root, { name: "garden", owners: ["@owner"], bmad });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Tester");
  git(root, "config", "user.email", "t@example.com");
  commit(root, "init");
  return { root, gov: loadGovernance(root) };
}

const COMPONENTS = {
  components: [
    { id: "billing", description: "Invoices", paths: ["src/billing/**"] },
    { id: "core", description: "Domain core", paths: ["src/core/**"] },
  ],
};

const archived = (root, dir, fields) => {
  const lines = Object.entries(fields).map(([k, v]) => `${k}: ${Array.isArray(v) ? `[${v.map((x) => `"${x}"`).join(", ")}]` : v}`);
  write(root, `changes/archived/${dir}/change.md`, `---\n${lines.join("\n")}\n---\n# ${fields.title}\n`);
};

/**
 * A project with one fixture per source: local logs (guard and routing), baseline history (an acknowledged
 * acceptance that added an except), archived change requests (a waived criterion, a withdrawn one), rules.json,
 * and Git history (suppressions added in code and in a document, a revert).
 */
function garden() {
  const { root } = project();
  write(root, "docs/architecture/components.json", JSON.stringify(COMPONENTS, null, 2));
  write(root, "docs/architecture/rules.json", JSON.stringify({ rules: [{ id: "AR-1", description: "Billing is pure", from: ["src/billing/**"], forbid_modules: ["fs"], except: ["src/billing/legacy.ts"] }] }, null, 2));
  const baseline = readJsonc(path.join(root, PATHS.baseline));
  writeJson(path.join(root, PATHS.baseline), {
    ...baseline,
    status: "accepted",
    version: "1.1.0",
    history: [
      { version: "1.0.0", change: "CR-0001", title: "Billing", at: ago(3), by: "Owner", files: [], ids: { added: [], changed: [], removed: [], rewritten: [] } },
      {
        version: "1.1.0",
        change: "CR-0001",
        title: "Billing exception",
        at: ago(2),
        by: "Owner",
        files: ["docs/architecture/rules.json"],
        ids: { added: [], changed: [], removed: [], rewritten: [] },
        rules: { added: [], removed: [], changed: [], except_added: [{ rule: "AR-1", pattern: "src/billing/legacy.ts" }] },
        acknowledged: ["AR-1: except added for src/billing/legacy.ts (the rule no longer applies there)"],
      },
    ],
  });
  archived(root, "CR-0001-billing", { id: "CR-0001", title: "Billing", type: "feature", status: "implemented", scope: ["src/billing/**"], criteria_met: ["AC-1"], criteria_waived: ["AC-2"], closed_at: ago(1) });
  archived(root, "CR-0002-core", { id: "CR-0002", title: "Core", type: "feature", status: "withdrawn", scope: ["src/core/**"], closed_at: ago(1) });
  commit(root, "design");

  write(root, "src/billing/invoice.ts", "// eslint-disable-next-line no-console\nconsole.log(1);\n");
  write(root, "src/core/model.py", "import os  # noqa: F401\n");
  write(root, "notes/howto.md", "Use `// eslint-disable-next-line` sparingly.\n");
  commit(root, "feat: billing and core\n\nChange-Request: CR-0001");
  write(root, "src/core/model.py", "import os  # noqa: F401\nx = 1\n");
  commit(root, "feat: core value\n\nChange-Request: CR-0002");
  git(root, "revert", "--no-edit", "HEAD");

  jsonl(root, PATHS.governanceLog, [
    { ts: ago(1), event: "denied", code: "AGD_ARCHITECTURE_VIOLATION", agent: "agd", tool: "edit", file: "src/billing/invoice.ts", rules: ["AR-1"] },
    { ts: ago(1), event: "denied", code: "AGD_HUMAN_ONLY", agent: "agd", action: "edit", resources: [path.join(root, "src/core/model.py")] },
    { ts: ago(400), event: "denied", code: "AGD_PREFLIGHT_REQUIRED", agent: "agd", action: "edit", resources: [path.join(root, "src/billing/old.ts")] },
    { ts: ago(1), event: "shell.protected_change", agent: "agd", command: "sed -i x docs/a.md", changed: ["docs/a.md"], deleted: [], created: [], restored: ["docs/a.md"], removed: [], unrestorable: [] },
    { ts: ago(1), event: "shell.protected_change", agent: "agd", command: "git pull", changed: ["docs/b.md"], deleted: [], created: [], restored: [], removed: [], unrestorable: [], kept_committed: true },
    { ts: ago(1), event: "preflight.outside_paths", file: "src/core/model.py", declared: ["src/core/other.py"], agent: "agd" },
    { ts: ago(1), event: "design.edit", cr: "CR-0001", file: "docs/x.md" },
  ]);
  jsonl(root, PATHS.routingLog, [
    { ts: ago(1), event: "model.request", agent: "agd", status: "violation", cr: "CR-0001" },
    { ts: ago(1), event: "model.request", agent: "agd", status: "compliant", cr: "CR-0001" },
  ]);
  return { root, gov: loadGovernance(root) };
}

const row = (report, id) => report.components.find((c) => c.component === id);

test("garden reads every source and attributes each signal to its component, (unmapped) for the rest", () => {
  const { root, gov } = garden();
  const report = gardenReport(root, gov, {});
  assert.deepEqual(row(report, "billing").counts, { denied: 2, restored: 0, outside: 0, routing: 1, ack: 1, waived: 1, dropped: 0, except: 1, revert: 0, suppression: 1, ci_failed: 0 });
  assert.deepEqual(row(report, "core").counts, { denied: 1, restored: 0, outside: 1, routing: 0, ack: 0, waived: 0, dropped: 1, except: 0, revert: 1, suppression: 1, ci_failed: 0 });
  assert.deepEqual(row(report, "(unmapped)").counts, { denied: 0, restored: 1, outside: 0, routing: 0, ack: 0, waived: 0, dropped: 0, except: 0, revert: 0, suppression: 0, ci_failed: 0 });
  // The document mentioning a suppression is not code; the file kept because Git committed it is not a restoration.
  assert.ok(!JSON.stringify(report).includes("notes/howto.md"));
  assert.ok(!JSON.stringify(report).includes("docs/b.md"));
  // Every signal states where it comes from: the local machine or the repository.
  assert.deepEqual(SIGNALS.filter((s) => s.source === "local").map((s) => s.key), ["denied", "restored", "outside", "routing"]);
  assert.ok(report.sources.local.some((s) => s.includes(PATHS.governanceLog)));
  assert.ok(report.sources.repository.some((s) => s.includes(PATHS.baseline)));
});

test("score and order are a documented weighted sum, and the same inputs give the same output", () => {
  const { root, gov } = garden();
  const report = gardenReport(root, gov, {});
  for (const c of report.components) {
    assert.equal(c.score, SIGNALS.reduce((n, s) => n + s.weight * c.counts[s.key], 0));
  }
  const order = report.components.map((c) => [c.score, c.component]);
  const sorted = [...order].sort((a, b) => b[0] - a[0] || (a[1] < b[1] ? -1 : 1));
  assert.deepEqual(order, sorted);
  assert.equal(renderGarden(gardenReport(root, gov, {})), renderGarden(gardenReport(root, gov, {})));
  assert.deepEqual(gardenReport(root, gov, {}), report);
  const text = renderGarden(report);
  assert.match(text, /Score = /);
  for (const s of SIGNALS) assert.match(text, new RegExp(`${s.weight}·${s.key}`));
});

test("findings name the ladder rung, the evidence and the exact next command; nothing is written", () => {
  const { root, gov } = garden();
  const before = git(root, "status", "--porcelain");
  const report = gardenReport(root, gov, { threshold: 1 });
  const billing = report.findings.find((f) => f.component === "billing");
  assert.equal(billing.rung, "architecture rule");
  assert.match(billing.next, /^agd change new "Garden: architecture rule for billing" --type structural --scope "src\/billing\/\*\*"$/);
  assert.ok(billing.evidence.codes.AGD_ARCHITECTURE_VIOLATION >= 1);
  assert.ok(billing.evidence.crs.includes("CR-0001"));
  assert.ok(billing.evidence.paths.some((p) => p.path === "src/billing/invoice.ts"));
  const core = report.findings.find((f) => f.component === "core");
  assert.ok(["contract", "skill/prompt", "lint/static check", "human review", "architecture rule"].includes(core.rung));
  const text = renderGarden(report);
  assert.match(text, /Findings/);
  assert.match(text, /next: agd change new "Garden: architecture rule for billing"/);
  assert.match(text, /writes nothing/);
  assert.equal(git(root, "status", "--porcelain"), before);
  // Above the default threshold only.
  const strict = gardenReport(root, gov, {});
  assert.ok(strict.findings.every((f) => row(strict, f.component).score >= strict.threshold));
});

test("--since keeps only the period; --component keeps one component", () => {
  const { root, gov } = garden();
  const all = gardenReport(root, gov, {});
  const recent = gardenReport(root, gov, { since: "30d" });
  assert.equal(row(all, "billing").counts.denied + row(all, "core").counts.denied + row(all, "(unmapped)").counts.denied, 3);
  assert.equal(row(recent, "billing").counts.denied + row(recent, "core").counts.denied + row(recent, "(unmapped)").counts.denied, 2);
  assert.ok(recent.period.since);
  assert.equal(all.period.since, null);
  const future = gardenReport(root, gov, { since: new Date(Date.now() + DAY).toISOString().slice(0, 10) });
  assert.ok(future.components.every((c) => c.score === 0));
  const one = gardenReport(root, gov, { component: "core" });
  assert.deepEqual(one.components.map((c) => c.component), ["core"]);
  assert.throws(() => gardenReport(root, gov, { component: "nope" }), /nope/);
});

test("CLI: agd garden prints the table, --json the report, and agents may run it", () => {
  const { root } = garden();
  const text = cli(root, "garden");
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /billing/);
  assert.match(text.stdout, /Local machine \(not versioned/);
  const json = cli(root, "garden", "--json", "--since", "30d", "--component", "billing");
  assert.equal(json.status, 0, json.stderr);
  const parsed = JSON.parse(json.stdout);
  assert.deepEqual(parsed.components.map((c) => c.component), ["billing"]);
  assert.equal(classifyAgd(["garden"]).kind, "agent");
  assert.equal(classifyAgd(["garden", "--json", "--since", "7d"]).kind, "agent");
  const { gov } = { gov: loadGovernance(root) };
  assert.notEqual(evaluateShell(gov, "node .engineering/agd/agd.mjs garden --since 30d").effect, "deny");
});

test("suppression patterns: defaults, configurable through garden.suppression_patterns, code files only", () => {
  const gov = parseGovernance(JSON.stringify({ schema_version: 1, project: "old" }));
  assert.deepEqual(gov.garden.suppression_patterns, DEFAULT_SUPPRESSION_PATTERNS);
  assert.deepEqual(DEFAULT_GOVERNANCE.garden.suppression_patterns, DEFAULT_SUPPRESSION_PATTERNS);
  for (const p of ["eslint-disable", "@ts-ignore", "@ts-expect-error", "# noqa", "# type: ignore", "#[allow(", "//nolint", "@SuppressWarnings", "// prettier-ignore", "rubocop:disable"]) {
    assert.ok(DEFAULT_SUPPRESSION_PATTERNS.includes(p), p);
  }
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "+++ b/src/a.ts",
    "+// @ts-ignore",
    "+// HACK: skip",
    "diff --git a/README.md b/README.md",
    "+++ b/README.md",
    "+// @ts-ignore in prose",
    "diff --git a/src/b.go b/src/b.go",
    "+++ b/src/b.go",
    "-//nolint",
    " //nolint",
  ].join("\n");
  assert.deepEqual(suppressionsInDiff(gov, diff), [{ file: "src/a.ts", pattern: "@ts-ignore", line: "// @ts-ignore" }]);
  const custom = { ...gov, garden: { ...gov.garden, suppression_patterns: ["HACK:"] } };
  assert.deepEqual(suppressionsInDiff(custom, diff), [{ file: "src/a.ts", pattern: "HACK:", line: "// HACK: skip" }]);
});

test("verify --diff warns SUPPRESSION_ADDED, tolerated by default in strict mode", () => {
  const { root } = project();
  assert.ok(DEFAULT_GOVERNANCE.ci.tolerated_warnings.includes("SUPPRESSION_ADDED"));
  git(root, "checkout", "-q", "-b", "feature");
  write(root, "src/a.ts", "// eslint-disable-next-line\nexport const a = 1;\n");
  write(root, "src/b.py", "x = 1  # type: ignore\n");
  commit(root, "feat: a");
  const gov = loadGovernance(root);
  const report = verifyDiff(root, gov, { base: "main", branch: "feature", strict: true }).report;
  const w = report.warnings.find((x) => x.code === "SUPPRESSION_ADDED");
  assert.ok(w, JSON.stringify(report));
  assert.match(w.message, /src\/a\.ts \(eslint-disable\)/);
  assert.match(w.message, /src\/b\.py \(# type: ignore\)/);
  assert.ok(!report.errors.some((e) => e.code === "SUPPRESSION_ADDED"));
  // A project that removes it from the tolerated list makes it strict.
  const none = { ...gov, ci: { ...gov.ci, tolerated_warnings: [] } };
  const strict = verifyDiff(root, none, { base: "main", branch: "feature", strict: true, governanceSource: "given" }).report;
  assert.ok(strict.errors.some((e) => e.code === "SUPPRESSION_ADDED"));
  // No suppression, no warning.
  const clean = verifyDiff(root, gov, { base: "main", head: "main", branch: "main" }).report;
  assert.ok(!clean.warnings.some((x) => x.code === "SUPPRESSION_ADDED"));
});

test("an acceptance with --ack records the acknowledged attention items in the baseline history", () => {
  const { root, gov } = project({ bmad: true });
  const validate = () => verifyProject(root, gov).report.errors.map((e) => `${e.code}: ${e.message}`);
  const first = createChange(root, gov, { title: "Initial baseline", type: "structural", scope: ["src/**"], introduces: ["FR-1"], acceptance: [{ ids: ["FR-1"], text: "Works." }] });
  write(root, "docs/design/prd/prd.md", "#### FR-1: Triage alerts\n\nAnalysts triage.\n");
  approveChange(root, gov, first.id, { by: "Owner", validate });
  assert.equal(loadBaseline(root).history.at(-1).acknowledged, undefined);
  commit(root, "baseline");
  const hole = createChange(root, gov, { title: "Legacy exception", type: "structural", scope: ["src/**"], acceptance: [{ ids: ["FR-1"], text: "Works." }] });
  write(root, "docs/architecture/rules.json", JSON.stringify({ rules: [{ id: "AR-1", description: "Core is pure", from: ["src/core/**"], forbid_paths: ["src/adapters/**"], except: ["src/core/legacy.py"] }] }));
  approveChange(root, gov, hole.id, { by: "Owner", ack: true });
  const entry = loadBaseline(root).history.at(-1);
  assert.deepEqual(entry.acknowledged, ["AR-1: except added for src/core/legacy.py (the rule no longer applies there)"]);
});

test("the note on closing without evidence counts replays as evidence and names the criteria that have neither", () => {
  const { root, gov } = project();
  const note = (r) => (r.notes ?? []).find((n) => n.includes("without recorded evidence"));
  // No implemented change request yet: the note still warns about the setting.
  assert.ok(note(gardenReport(root, gov, {})));
  const closed = ago(2);
  archived(root, "CR-0001-a", { id: "CR-0001", title: "a", type: "feature", status: "implemented", scope: ["src/**"], criteria_met: ["AC-1", "AC-2"], criteria_replay: ["AC-1=check-done"], criteria_evidence: ["AC-2=test passes"], closed_at: closed });
  archived(root, "CR-0002-b", { id: "CR-0002", title: "b", type: "feature", status: "implemented", scope: ["src/**"], criteria_met: ["AC-1"], criteria_replay: ["AC-1=check-done"], closed_at: closed });
  assert.equal(note(gardenReport(root, gov, {})), undefined, "every met criterion has evidence or a replay");
  archived(root, "CR-0003-c", { id: "CR-0003", title: "c", type: "feature", status: "implemented", scope: ["src/**"], criteria_met: ["AC-1", "AC-2"], criteria_replay: ["AC-2=check-done"], closed_at: closed });
  assert.match(note(gardenReport(root, gov, {})), /CR-0003\/AC-1/);
  assert.doesNotMatch(note(gardenReport(root, gov, {})), /AC-2/);
});
