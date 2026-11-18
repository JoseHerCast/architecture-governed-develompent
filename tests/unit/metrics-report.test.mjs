// agd metrics: a report in decision units from repository data only (archived change requests, their metrics.json,
// ci-results.json, baseline history, trust, the gardener's repository signals), so every clone and CI print the same.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { PATHS, loadGovernance } from "../../tools/agd/lib/config.mjs";
import { classifyAgd } from "../../tools/agd/lib/policy.mjs";
import { metricsReport, pendingDecisions, renderMetrics, renderMetricsMarkdown, renderPending } from "../../tools/agd/lib/report.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { readJsonc, writeJson } from "../../tools/agd/lib/util.mjs";

const CLI = path.resolve("tools/agd/agd.mjs");
const DAY = 86400e3;
// A fixed "now": the report must not depend on the clock. Period 30d: 2026-10-18T12:00Z → now; previous: the 30 days before.
const NOW = Date.parse("2026-11-17T12:00:00Z");

const write = (root, rel, text) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const archived = (root, fields, metrics) => {
  const lines = Object.entries(fields).map(([k, v]) => `${k}: ${Array.isArray(v) ? `[${v.map((x) => `"${x}"`).join(", ")}]` : v}`);
  write(root, `changes/archived/${fields.id}-x/change.md`, `---\n${lines.join("\n")}\n---\n# ${fields.id}\n`);
  if (metrics !== undefined) writeJson(path.join(root, `changes/archived/${fields.id}-x/metrics.json`), metrics);
};
/** The metrics.json T2 writes at close, reduced to what the report reads. cost null: closed on a machine without logs. */
const metricsJson = (cr, cost, { tokens = 1000, mistakes = {} } = {}) => ({
  version: 1,
  cr,
  cost_usd: cost,
  tokens: cost === null ? null : { input: tokens, output: tokens / 2, reasoning: 0, cache_read: 5000, cache_write: 0 },
  mistakes: { denied: null, restored: null, outside: null, routing: null, ack: 0, waived: 0, dropped: 0, except: 0, revert: null, suppression: null, ci_failed: null, ...mistakes },
});
const feature = (id, { created, opened, approved, closed, by = "Owner", met = ["AC-1"], replay = [], waived = [], scope = "src/cli/**", type = "feature", status = "implemented" }) => ({
  id,
  type,
  status,
  scope: [scope],
  created,
  ...(opened ? { design_opened_at: opened } : {}),
  approved_at: approved,
  closed_at: closed,
  closed_by: by,
  criteria_met: met,
  ...(replay.length ? { criteria_replay: replay } : {}),
  ...(waived.length ? { criteria_waived: waived } : {}),
});

/**
 * Current period (2026-10-18 → 2026-11-17): three cli features (waiting 3, 2, 1 days; building 1, 3, 3), three tasks
 * patches with waived criteria, one withdrawn feature. Previous period: three cli features (waiting 1, building 1)
 * and three tasks patches with waived criteria. AR-1 (src/tasks/**) was added 2026-10-25: as many tasks mistakes after it as before.
 */
function project({ current = true, previous = true } = {}) {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-metrics-report-")), "repo");
  initProject(root, { name: "metrics-report", owners: ["@owner"] });
  write(root, "docs/architecture/components.json", JSON.stringify({ components: [{ id: "cli", paths: ["src/cli/**"] }, { id: "tasks", paths: ["src/tasks/**"] }] }));
  write(root, "docs/architecture/rules.json", JSON.stringify({ rules: [{ id: "AR-1", description: "Tasks stay pure", from: ["src/tasks/**"], forbid_paths: ["src/adapters/**"] }] }));
  const govFile = path.join(root, PATHS.governance);
  writeJson(govFile, { ...readJsonc(govFile), verification: { ...readJsonc(govFile).verification, control_cli: "node app.mjs" } });
  if (current) {
    archived(root, feature("CR-0001", { created: "2026-10-20", opened: "2026-10-21T00:00:00.000Z", approved: "2026-10-23T00:00:00.000Z", closed: "2026-10-24T00:00:00.000Z", by: "agent", met: ["AC-1", "AC-2"], replay: ["AC-1=check a", "AC-2=check b"] }), metricsJson("CR-0001", 2, { mistakes: { denied: 2 } }));
    archived(root, feature("CR-0002", { created: "2026-10-25", approved: "2026-10-27T00:00:00.000Z", closed: "2026-10-30T00:00:00.000Z" }), metricsJson("CR-0002", 4, { mistakes: { denied: 0 } }));
    archived(root, feature("CR-0003", { created: "2026-11-01", approved: "2026-11-02T00:00:00.000Z", closed: "2026-11-05T00:00:00.000Z", by: "agent", replay: ["AC-1=check c"] }), metricsJson("CR-0003", 3));
    const patch = (id, closed) => feature(id, { type: "patch", scope: "src/tasks/**", created: "2026-11-06", approved: "2026-11-06T12:00:00.000Z", closed, met: [], waived: ["AC-1"] });
    archived(root, patch("CR-0004", "2026-11-08T00:00:00.000Z"), metricsJson("CR-0004", null));
    archived(root, patch("CR-0005", "2026-11-10T00:00:00.000Z"));
    archived(root, patch("CR-0006", "2026-11-12T00:00:00.000Z"));
    archived(root, { id: "CR-0007", type: "feature", status: "withdrawn", scope: ["src/cli/**"], created: "2026-11-13", closed_at: "2026-11-14T00:00:00.000Z", closed_by: "Owner" });
  }
  if (previous) {
    for (const [id, day] of [["CR-0011", 20], ["CR-0012", 25], ["CR-0013", 30]]) {
      archived(root, feature(id, { created: `2026-09-${day - 2}`, approved: `2026-09-${day - 1}T00:00:00.000Z`, closed: `2026-09-${day}T00:00:00.000Z`, replay: ["AC-1=check"] }), metricsJson(id, 2));
    }
    for (const [id, day] of [["CR-0014", "05"], ["CR-0015", "08"], ["CR-0016", "12"]]) {
      archived(root, feature(id, { type: "patch", scope: "src/tasks/**", created: `2026-10-${day}`, approved: `2026-10-${day}T01:00:00.000Z`, closed: `2026-10-${day}T02:00:00.000Z`, met: [], waived: ["AC-1"] }));
    }
  }
  const baseline = readJsonc(path.join(root, PATHS.baseline));
  writeJson(path.join(root, PATHS.baseline), {
    ...baseline,
    status: "accepted",
    version: "1.1.0",
    history: [
      { version: "1.0.0", change: "CR-0000", title: "Start", at: "2026-01-01T00:00:00.000Z", by: "Owner", files: [], ids: { added: [], changed: [], removed: [], rewritten: [] } },
      { version: "1.1.0", change: "CR-0099", title: "Rule", at: "2026-10-25T00:00:00.000Z", by: "Owner", files: [], ids: { added: [], changed: [], removed: [], rewritten: [] }, rules: { added: ["AR-1"], removed: [], changed: [], except_added: [] } },
    ],
  });
  writeJson(path.join(root, PATHS.ciResults), {
    version: 1,
    runs: [
      { id: 1, cr: "CR-0002", conclusion: "failure", name: "ci", at: "2026-10-29T00:00:00.000Z" },
      { id: 2, cr: "CR-0002", conclusion: "success", name: "ci", at: "2026-10-29T01:00:00.000Z" },
      { id: 3, cr: "CR-0003", conclusion: "success", name: "ci", at: "2026-11-04T00:00:00.000Z" },
    ],
  });
  return { root, gov: loadGovernance(root) };
}

test("metrics: waiting days start at created_at when the CR has it, at the date of created otherwise", () => {
  const { root, gov } = project({ current: false, previous: false });
  archived(root, { ...feature("CR-0021", { created: "2026-11-10", approved: "2026-11-10T18:00:00.000Z", closed: "2026-11-11T18:00:00.000Z" }), created_at: "2026-11-10T12:00:00.000Z" });
  archived(root, feature("CR-0022", { created: "2026-11-10", approved: "2026-11-11T00:00:00.000Z", closed: "2026-11-12T00:00:00.000Z" }));
  const f = metricsReport(root, gov, { since: "30d", now: NOW }).current.delivery.days.feature;
  assert.equal(f.waiting_median, 0.625, "0.25 days from created_at (CR-0021) and 1 day from the date (CR-0022)");
  assert.equal(f.total_median, 1.625);
});

const decision = (report, pattern) => report.decisions.find((d) => pattern.test(d.text));

test("metrics: delivery splits waiting for the human from building, by type, with the share closed by the agent", () => {
  const { root, gov } = project();
  const r = metricsReport(root, gov, { since: "30d", now: NOW });
  assert.equal(r.period.from, "2026-10-18T12:00:00.000Z");
  assert.equal(r.period.to, "2026-11-17T12:00:00.000Z");
  assert.equal(r.previous.from, "2026-09-18T12:00:00.000Z");
  const d = r.current.delivery;
  assert.equal(d.closed, 7);
  assert.deepEqual(d.by_status, { implemented: 6, withdrawn: 1 });
  assert.deepEqual(d.by_type, { feature: 4, patch: 3 });
  assert.deepEqual(d.closed_by, { agent: 2, human: 5 });
  const f = d.days.feature;
  assert.equal(f.count, 3);
  assert.equal(f.waiting_median, 2, "created → approved: 3, 2, 1 days");
  assert.equal(f.building_median, 3, "approved → closed: 1, 3, 3 days");
  assert.equal(f.total_median, 4);
  // Only CR-0001 opened a design window: 1 day to open it, 2 days inside it.
  assert.equal(f.to_design_median, 1);
  assert.equal(f.design_median, 2);
});

test("metrics: cost comes from metrics.json, and missing cost is reported as missing, never as 0", () => {
  const { root, gov } = project();
  const r = metricsReport(root, gov, { since: "30d", now: NOW });
  assert.deepEqual(r.current.cost.feature, { crs: 3, with_cost: 3, cost_median: 3, cost_total: 9, tokens_median: 1500, tokens_total: 4500 });
  // CR-0004's metrics.json has cost null; CR-0005 and CR-0006 have no metrics.json.
  assert.deepEqual(r.current.cost.patch, { crs: 3, with_cost: 0, cost_median: null, cost_total: null, tokens_median: null, tokens_total: null });
  const text = renderMetrics(r);
  assert.match(text, /patch: no cost data \(0 of 3 change requests/);
  assert.doesNotMatch(text, /patch[^\n]*\$0\.00/);
});

test("metrics: quality counts replays, clean first tries (as trust does), failed CI runs and mistakes per change request", () => {
  const { root, gov } = project();
  const q = metricsReport(root, gov, { since: "30d", now: NOW }).current.quality;
  assert.deepEqual(q.replay, { met: 4, replayed: 3, share: 0.75 });
  assert.deepEqual(q.clean, { implemented: 6, clean: 2, share: 0.3333 }, "CR-0002 had a failed CI run; the patches waived criteria");
  assert.deepEqual(q.ci, { crs_with_runs: 2, runs: 3, failed: 1, failed_per_cr: 0.5 });
  // Mistakes per change request with data (metrics.json): denied measured on CR-0001 and CR-0002 only.
  assert.deepEqual(q.mistakes.denied, { crs: 2, total: 2, per_cr: 1 });
  assert.equal(q.mistakes.restored, undefined, "a signal nobody measured is left out");
});

test("metrics: decisions from trust, rule verdicts and trends; the headline comes first", () => {
  const { root, gov } = project();
  const r = metricsReport(root, gov, { since: "30d", now: NOW });
  assert.ok(decision(r, /^cli: may run in parallel \(trust 0\.83\)/), JSON.stringify(r.decisions, null, 2));
  assert.ok(decision(r, /^tasks: restricted \(trust 0\.00\).*restricted_components/));
  assert.ok(decision(r, /^AR-1: no change after 23\.5 days.*consider removing it/));
  // Days per feature: median 4 now, 2 before (+100%); cost per feature: 3 now, 2 before (+50%).
  assert.ok(decision(r, /^days per feature rose 100% vs the previous period \(median 2\.0 → 4\.0\)/));
  assert.ok(decision(r, /^cost per feature rose 50% vs the previous period \(median \$2\.00 → \$3\.00\)/));
  // The gardener's repository signals: three waived criteria in tasks (weight 3 each) reach garden.min_score.
  assert.ok(decision(r, /^tasks: recurring mistakes \(garden score 9\).*contract/));
  assert.ok(!decision(r, /not enough data/));
  const text = renderMetrics(r);
  assert.ok(text.indexOf("Decisions") < text.indexOf("Delivery"), "decisions are the headline");
  assert.deepEqual(r.trend.feature.total_median, { previous: 2, current: 4, change: 1 });
});

test("metrics: too few closed change requests says so instead of deciding on noise", () => {
  const { root, gov } = project({ previous: false });
  // Only the last 6 days: CR-0006 and CR-0007 closed in it.
  const r = metricsReport(root, gov, { since: "6d", now: NOW });
  assert.equal(r.current.delivery.closed, 2);
  const line = decision(r, /not enough data/);
  assert.equal(line.text, "not enough data yet (1 implemented change request closed in the period, need 3): no delivery, cost or quality decision");
  assert.ok(!decision(r, /vs the previous period/), "no trend without a previous period");
});

test("metrics: repository data only — local logs do not change the report, and two runs print the same bytes", () => {
  const { root, gov } = project();
  const first = renderMetricsMarkdown(metricsReport(root, gov, { since: "30d", now: NOW }));
  mkdirSync(path.join(root, PATHS.local), { recursive: true });
  appendFileSync(path.join(root, PATHS.governanceLog), `${JSON.stringify({ ts: "2026-11-01T00:00:00.000Z", event: "denied", code: "AGD_HUMAN_ONLY", file: "src/tasks/a.ts" })}\n`);
  appendFileSync(path.join(root, PATHS.usageLog), `${JSON.stringify({ ts: "2026-11-01T00:00:00.000Z", event: "usage", cr: "CR-0005", cost: 9 })}\n`);
  const second = renderMetricsMarkdown(metricsReport(root, gov, { since: "30d", now: NOW }));
  assert.equal(second, first);
  assert.deepEqual(metricsReport(root, gov, { since: "30d", now: NOW }), metricsReport(root, gov, { since: "30d", now: NOW }));
});

test("metrics --markdown: headings and short tables for a GitHub job summary", () => {
  const { root, gov } = project();
  const md = renderMetricsMarkdown(metricsReport(root, gov, { since: "30d", now: NOW }));
  assert.match(md, /^## agd metrics: 2026-10-18 → 2026-11-17\n/);
  const headings = [...md.matchAll(/^### (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(headings, ["Decisions", "Delivery", "Cost", "Quality", "Trend", "Sources"]);
  assert.match(md, /\| Type \| Implemented \| Waiting for the human \(median days\) \| Building \(median days\) \| Total \(median days\) \|/);
  assert.match(md, /\| feature \| 3 \| 2\.0 \| 3\.0 \| 4\.0 \|/);
  assert.match(md, /- cli: may run in parallel/);
});

test("agd metrics CLI: --json and --markdown, an invalid --since is refused, and agents may run it", () => {
  const { root } = project();
  const json = spawnSync(process.execPath, [CLI, "metrics", "--json", "--since", "30d"], { cwd: root, encoding: "utf8" });
  assert.equal(json.status, 0, json.stderr);
  const parsed = JSON.parse(json.stdout);
  assert.ok(Array.isArray(parsed.decisions));
  const md = spawnSync(process.execPath, [CLI, "metrics", "--markdown"], { cwd: root, encoding: "utf8" });
  assert.equal(md.status, 0, md.stderr);
  assert.match(md.stdout, /^## agd metrics: /);
  const text = spawnSync(process.execPath, [CLI, "metrics"], { cwd: root, encoding: "utf8" });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^agd metrics: /);
  const bad = spawnSync(process.execPath, [CLI, "metrics", "--since", "yesterday"], { cwd: root, encoding: "utf8" });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Invalid --since "yesterday"/);
  assert.equal(classifyAgd(["metrics", "--markdown"]).kind, classifyAgd(["garden"]).kind, "read-only like garden: allowed to agents");
});

test("pending decisions: only what needs the human, in at most five lines, the same on every run", () => {
  const { root, gov } = project();
  const r = metricsReport(root, gov, { since: "30d", now: NOW });
  const pending = pendingDecisions(r);
  assert.ok(pending.length > 0);
  assert.ok(pending.every((d) => r.decisions.includes(d)), "a subset of the report's decisions");
  const texts = pending.map((d) => d.text).join("\n");
  assert.match(texts, /AR-1: no change after/, "a rule with no effect");
  assert.match(texts, /tasks: restricted/, "a restricted component");
  assert.match(texts, /tasks: recurring mistakes \(garden score 9\)/, "a garden finding at or above min_score");
  assert.match(texts, /1 of 4 met criteria has no replay/, "a replay gap");
  assert.doesNotMatch(texts, /rose|fell/, "trends are information, not a pending decision");
  assert.doesNotMatch(texts, /cli: may run in parallel/, "cli was already parallel when the period started: nothing changed");
  const lines = renderPending(r);
  assert.ok(lines.length <= 5, lines.join("\n"));
  assert.match(lines[0], /^agd: pending decisions for the human/);
  assert.match(lines.at(-1), /^- (… and \d+ more: run agd metrics|.+)/);
  assert.deepEqual(renderPending(metricsReport(root, gov, { since: "30d", now: NOW })), lines);
});

test("pending decisions: a component that reached parallel during the period is one", () => {
  const { root, gov } = project({ previous: false });
  // No failed CI run: cli is clean in all three of its change requests now, and had none when the period started.
  writeJson(path.join(root, PATHS.ciResults), { version: 1, runs: [] });
  const r = metricsReport(root, gov, { since: "30d", now: NOW });
  assert.ok(pendingDecisions(r).some((d) => /^cli: may run in parallel/.test(d.text)), JSON.stringify(r.decisions, null, 2));
});

test("pending decisions: nothing to decide prints nothing (agd metrics --pending)", () => {
  const { root, gov } = project({ current: false, previous: false });
  assert.deepEqual(renderPending(metricsReport(root, gov, { since: "30d", now: NOW })), []);
  const quiet = spawnSync(process.execPath, [CLI, "metrics", "--pending"], { cwd: root, encoding: "utf8" });
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(quiet.stdout, "");
  const full = project();
  const loud = spawnSync(process.execPath, [CLI, "metrics", "--pending"], { cwd: full.root, encoding: "utf8" });
  assert.equal(loud.status, 0, loud.stderr);
  assert.match(loud.stdout, /^agd: pending decisions for the human/);
  assert.equal(classifyAgd(["metrics", "--pending"]).kind, "agent");
});
