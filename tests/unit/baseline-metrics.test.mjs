// The pre-agd baseline: Git history before agd was installed, stored once in .engineering/baseline-metrics.json, so
// agd metrics can compare "before agd" with "now" on the same measures.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { computeBaseline, isFix, isRevert, readBaselineMetrics, writeBaselineMetrics } from "../../tools/agd/lib/baseline-metrics.mjs";
import { PATHS, loadGovernance } from "../../tools/agd/lib/config.mjs";
import { classifyAgd } from "../../tools/agd/lib/policy.mjs";
import { metricsReport, renderMetrics, renderMetricsMarkdown } from "../../tools/agd/lib/report.mjs";
import { initProject, renderClaudeSettings } from "../../tools/agd/lib/scaffold.mjs";

const CLI = path.resolve("tools/agd/agd.mjs");
const DAY = 86400e3;
// The last commit before agd: 2026-08-01. Its 90-day window starts 2026-05-03.
const LAST = Date.parse("2026-08-01T12:00:00Z");
const ADOPTION = Date.parse("2026-08-02T12:00:00Z");
const NOW = Date.parse("2026-09-01T12:00:00Z");

const iso = (ms) => new Date(ms).toISOString();

function repo() {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-baseline-")), "repo");
  mkdirSync(root, { recursive: true });
  run(root, ["init", "-q", "-b", "main"]);
  run(root, ["config", "user.email", "t@example.com"]);
  run(root, ["config", "user.name", "Tester"]);
  run(root, ["config", "commit.gpgsign", "false"]);
  return root;
}

function run(root, args, env = {}) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, ...env } });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A commit at `at` (epoch ms) touching `files` files under src/. */
function commit(root, at, message, files = 1) {
  for (let i = 0; i < files; i++) {
    mkdirSync(path.join(root, "src"), { recursive: true });
    writeFileSync(path.join(root, `src/f${i}.txt`), `${message} ${at}\n`);
  }
  run(root, ["add", "-A"]);
  const date = iso(at);
  run(root, ["commit", "-q", "--allow-empty", "-m", message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
}

/**
 * Pre-agd history: one commit 120 days before the last one (outside the window), then ten in the window: two reverts,
 * three fixes, files changed 1,1,1,2,2,2,3,3,4,5 (median 2).
 */
function preAgdHistory(root) {
  commit(root, LAST - 120 * DAY, "feat: very old", 7);
  const plan = [
    ["feat: a", 1], ["fix: b", 1], ["fix(core): c", 1], ["hotfix d", 2], ['Revert "feat: a"\n\nThis reverts commit 1234567.', 2],
    ["revert: e", 2], ["chore: f", 3], ["feat: g", 3], ["docs: h", 4], ["feat: i", 5],
  ];
  plan.forEach(([message, files], i) => commit(root, LAST - (plan.length - 1 - i) * 7 * DAY, message, files));
}

test("baseline: revert and fix commits are recognised by their message", () => {
  for (const m of ['Revert "feat: x"', "revert: x", "revert(core)!: x", "feat: y\n\nThis reverts commit abcdef1."]) assert.ok(isRevert(m), m);
  for (const m of ["feat: revert later", "chore: reverting"]) assert.ok(!isRevert(m), m);
  for (const m of ["fix: x", "fix(core): x", "fix!: x", "Fix the login", "fixes #12", "Fixed typo", "hotfix: x", "Hotfix login"]) assert.ok(isFix(m), m);
  for (const m of ["feat: fix later", "fixup! feat", "prefix: x", "chore: fix"]) assert.ok(!isFix(m), m);
});

test("baseline: measures the 90 days before the commit that added governance.json, deterministically", () => {
  const root = repo();
  preAgdHistory(root);
  initProject(root, { name: "baseline", owners: ["@owner"] });
  rmSync(path.join(root, PATHS.baselineMetrics), { force: true });
  run(root, ["add", "-A"]);
  run(root, ["commit", "-q", "-m", "chore: add agd governance"], { GIT_AUTHOR_DATE: iso(ADOPTION), GIT_COMMITTER_DATE: iso(ADOPTION) });
  commit(root, ADOPTION + 5 * DAY, "fix: after agd", 1); // after adoption: never part of the baseline

  const b = computeBaseline(root);
  assert.equal(b.adoption_commit, run(root, ["log", "-1", "--format=%H", "--", PATHS.governance]));
  assert.equal(b.last_commit_before_agd, run(root, ["rev-parse", `${b.adoption_commit}^`]));
  assert.equal(b.window_days, 90);
  assert.equal(b.to, iso(LAST));
  assert.equal(b.from, iso(LAST - 90 * DAY));
  assert.equal(b.commits, 10, "the very old commit is outside the window, the one after agd is not before agd");
  assert.equal(b.revert_share, 0.2);
  assert.equal(b.fix_share, 0.3);
  assert.equal(b.files_changed_median, 2);
  assert.equal(b.commits_per_week, 0.78, "10 commits over 90 days (12.86 weeks)");
  assert.deepEqual(computeBaseline(root), b, "the same history gives the same baseline");
});

test("baseline: written once when absent, kept afterwards, recomputed only with force", () => {
  const root = repo();
  preAgdHistory(root);
  initProject(root, { name: "baseline", owners: ["@owner"] });
  const file = path.join(root, PATHS.baselineMetrics);
  assert.ok(existsSync(file), "agd init writes the baseline");
  const first = readFileSync(file, "utf8");
  // At init the governance file is not committed yet: all history up to HEAD counts.
  assert.equal(JSON.parse(first).commits, 10);
  assert.equal(JSON.parse(first).adoption_commit, null);
  run(root, ["add", "-A"]);
  run(root, ["commit", "-q", "-m", "chore: add agd governance"], { GIT_AUTHOR_DATE: iso(ADOPTION), GIT_COMMITTER_DATE: iso(ADOPTION) });
  // After the adoption commit the same history is measured: same numbers, now with the adoption commit named.
  const later = computeBaseline(root);
  assert.deepEqual({ ...later, adoption_commit: null }, JSON.parse(first));
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(first), commits: 99 }, null, 2)}\n`);
  assert.equal(writeBaselineMetrics(root).written, false, "an existing baseline is never replaced silently");
  assert.equal(readBaselineMetrics(root).commits, 99);
  const forced = writeBaselineMetrics(root, { force: true });
  assert.equal(forced.written, true);
  assert.equal(readBaselineMetrics(root).commits, 10);
});

test("baseline: init outside a Git repository writes nothing and does not fail; a repository with no history says so", () => {
  const plain = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-baseline-plain-")), "p");
  initProject(plain, { name: "plain" });
  assert.ok(!existsSync(path.join(plain, PATHS.baselineMetrics)));
  const empty = repo();
  initProject(empty, { name: "empty" });
  const b = JSON.parse(readFileSync(path.join(empty, PATHS.baselineMetrics), "utf8"));
  assert.equal(b.commits, 0);
  assert.equal(b.note, "no Git history before agd");
});

test("metrics: a Before agd section compares the baseline with the period on the same measures", () => {
  const root = repo();
  preAgdHistory(root);
  initProject(root, { name: "baseline", owners: ["@owner"] });
  run(root, ["add", "-A"]);
  run(root, ["commit", "-q", "-m", "chore: add agd governance"], { GIT_AUTHOR_DATE: iso(ADOPTION), GIT_COMMITTER_DATE: iso(ADOPTION) });
  // The 30 days before NOW: the adoption commit (11 files and more) and four commits, one of them a fix.
  for (const [i, m] of ["feat: x", "fix: y", "feat: z", "docs: w"].entries()) commit(root, ADOPTION + (i + 1) * 5 * DAY, m, 1);
  const r = metricsReport(root, loadGovernance(root), { since: "30d", now: NOW });
  assert.equal(r.before_agd.baseline.commits, 10);
  assert.equal(r.before_agd.current.commits, 5);
  assert.equal(r.before_agd.current.fix_share, 0.2);
  assert.equal(r.before_agd.current.revert_share, 0);
  const text = renderMetrics(r);
  assert.match(text, /\nBefore agd \(/);
  assert.match(text, /commits per week: 0\.78 → 1\.17/);
  assert.match(text, /revert commits: 20% → 0%/);
  assert.match(text, /fix commits: 30% → 20%/);
  assert.match(text, /files changed per commit \(median\): 2 → 1/);
  assert.ok(text.indexOf("Before agd") < text.indexOf("Sources"));
  const md = renderMetricsMarkdown(r);
  assert.match(md, /### Before agd/);
  assert.match(md, /\| fix commits \| 30% \| 20% \|/);
  assert.ok(r.sources.some((s) => s.startsWith(PATHS.baselineMetrics)));
  assert.equal(renderMetrics(metricsReport(root, loadGovernance(root), { since: "30d", now: NOW })), text, "deterministic");
});

test("metrics: when --since reaches before the adoption commit, the 'now' side starts at the adoption and says so", () => {
  const root = repo();
  preAgdHistory(root);
  initProject(root, { name: "baseline", owners: ["@owner"] });
  run(root, ["add", "-A"]);
  run(root, ["commit", "-q", "-m", "chore: add agd governance"], { GIT_AUTHOR_DATE: iso(ADOPTION), GIT_COMMITTER_DATE: iso(ADOPTION) });
  for (const [i, m] of ["feat: x", "fix: y", "feat: z", "docs: w"].entries()) commit(root, ADOPTION + (i + 1) * 5 * DAY, m, 1);
  // 60 days back from NOW reaches five pre-agd commits (one of them the "revert: e"): none of them is "now".
  const r = metricsReport(root, loadGovernance(root), { since: "60d", now: NOW });
  assert.equal(r.before_agd.current.commits, 5, "the adoption commit and the four after it");
  assert.equal(r.before_agd.current.revert_share, 0);
  assert.equal(r.before_agd.current.from, iso(ADOPTION));
  assert.equal(r.before_agd.current.clipped_to_adoption, true);
  assert.match(renderMetrics(r), /commits on HEAD since agd was adopted \(2026-08-02; the period starts earlier\)/);
  assert.match(renderMetrics(r), /commits per week: 0\.78 → 1\.17/, "the rate is over the days since adoption, not the 60-day period");
  assert.match(renderMetricsMarkdown(r), /since agd was adopted/);
  const inside = metricsReport(root, loadGovernance(root), { since: "20d", now: NOW });
  assert.equal(inside.before_agd.current.clipped_to_adoption, false);
  assert.doesNotMatch(renderMetrics(inside), /since agd was adopted/);
});

test("metrics: without a baseline file there is no Before agd section, and the report says how to record one", () => {
  const root = repo();
  preAgdHistory(root);
  initProject(root, { name: "baseline", owners: ["@owner"] });
  rmSync(path.join(root, PATHS.baselineMetrics));
  const r = metricsReport(root, loadGovernance(root), { since: "30d", now: NOW });
  assert.equal(r.before_agd, null);
  assert.doesNotMatch(renderMetrics(r), /\nBefore agd/);
  assert.ok(r.sources.some((s) => s.includes("agd metrics --baseline")));
});

test("agd metrics --baseline is a human command that writes the file when absent", () => {
  const root = repo();
  preAgdHistory(root);
  initProject(root, { name: "baseline", owners: ["@owner"] });
  rmSync(path.join(root, PATHS.baselineMetrics));
  assert.equal(classifyAgd(["metrics", "--baseline"]).kind, "human");
  assert.equal(classifyAgd(["metrics", "--json"]).kind, "agent");
  assert.match(renderClaudeSettings(loadGovernance(root)), /agd\.mjs metrics --baseline/);
  const first = spawnSync(process.execPath, [CLI, "metrics", "--baseline"], { cwd: root, encoding: "utf8" });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /baseline-metrics\.json written/);
  assert.match(first.stdout, /10 commits/);
  const again = spawnSync(process.execPath, [CLI, "metrics", "--baseline"], { cwd: root, encoding: "utf8" });
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /already recorded/);
});
