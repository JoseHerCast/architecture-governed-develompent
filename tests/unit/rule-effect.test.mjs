// Rule effectiveness: for each architecture rule a baseline acceptance added, `agd garden` compares the score of
// the rule's components in equal windows before and after that acceptance, and says whether mistakes dropped.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_GOVERNANCE, PATHS, loadGovernance } from "../../tools/agd/lib/config.mjs";
import { gardenReport, renderGarden } from "../../tools/agd/lib/garden.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { readJsonc, writeJson } from "../../tools/agd/lib/util.mjs";

const CLI = path.resolve("tools/agd/agd.mjs");
const DAY = 86400e3;
// A fixed "now": the report must not depend on the clock.
const NOW = Date.parse("2026-11-01T12:00:00Z");
const at = (daysBefore) => new Date(NOW - daysBefore * DAY).toISOString();

const write = (root, rel, text) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/**
 * A project whose baseline history added AR-2 (src/core/**) `addedDaysAgo` days before NOW, and one guard denial in
 * src/core per entry of `core` (days before NOW). `other` are denials in src/billing, which AR-2 does not cover.
 */
function project({ addedDaysAgo = 20, core = [], other = [], rules } = {}) {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-rule-effect-")), "repo");
  initProject(root, { name: "rule-effect", owners: ["@owner"] });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Tester");
  git(root, "config", "user.email", "t@example.com");
  write(root, "docs/architecture/components.json", JSON.stringify({ components: [{ id: "core", paths: ["src/core/**"] }, { id: "billing", paths: ["src/billing/**"] }] }));
  write(root, "docs/architecture/rules.json", JSON.stringify(rules ?? { rules: [{ id: "AR-2", description: "Core is pure", from: ["src/core/**"], forbid_paths: ["src/adapters/**"] }] }));
  const baseline = readJsonc(path.join(root, PATHS.baseline));
  writeJson(path.join(root, PATHS.baseline), {
    ...baseline,
    status: "accepted",
    version: "1.1.0",
    history: [
      { version: "1.0.0", change: "CR-0001", title: "Start", at: at(400), by: "Owner", files: [], ids: { added: [], changed: [], removed: [], rewritten: [] } },
      {
        version: "1.1.0",
        change: "CR-0007",
        title: "Garden: architecture rule for core",
        at: at(addedDaysAgo),
        by: "Owner",
        files: ["docs/architecture/rules.json"],
        ids: { added: [], changed: [], removed: [], rewritten: [] },
        rules: { added: ["AR-2"], removed: [], changed: [], except_added: [] },
      },
    ],
  });
  const denial = (daysBefore, file) => `${JSON.stringify({ ts: at(daysBefore), event: "denied", code: "AGD_HUMAN_ONLY", agent: "agd", file })}\n`;
  mkdirSync(path.join(root, PATHS.local), { recursive: true });
  appendFileSync(path.join(root, PATHS.governanceLog), [...core.map((d) => denial(d, "src/core/a.ts")), ...other.map((d) => denial(d, "src/billing/b.ts"))].join(""));
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  return { root, gov: loadGovernance(root) };
}

const effect = (report, id = "AR-2") => report.rules.items.find((r) => r.rule === id);

test("garden reports, per rule added in the baseline history, its components and equal windows before and after", () => {
  const { root, gov } = project({ core: [35, 30, 25, 22, 10], other: [30, 30, 30] });
  const report = gardenReport(root, gov, { now: NOW });
  const r = effect(report);
  assert.equal(r.change, "CR-0007");
  assert.equal(r.version, "1.1.0");
  assert.equal(r.at, at(20));
  assert.deepEqual(r.components, ["core"]);
  assert.equal(r.components_from, "rule");
  // The window is the time since the rule (20 days), capped by garden.rule_window_days (30).
  assert.equal(r.window_days, 20);
  assert.deepEqual(r.before, { from: at(40), to: at(20), score: 4, events: 4 });
  assert.deepEqual(r.after, { from: at(20), to: at(0), score: 1, events: 1 });
  assert.equal(r.verdict, "effective");
  assert.deepEqual(report.rules.settings, { window_days: 30, min_days: 14, min_events: 3 });
  assert.deepEqual(DEFAULT_GOVERNANCE.garden.rule_window_days, 30);
});

test("verdicts: effective at half or less, worse when it grew, no change otherwise", () => {
  const half = project({ core: [30, 29, 28, 27, 5, 4] });
  assert.equal(effect(gardenReport(half.root, half.gov, { now: NOW })).verdict, "effective");
  const worse = project({ core: [30, 29, 28, 10, 9, 8, 7] });
  assert.equal(effect(gardenReport(worse.root, worse.gov, { now: NOW })).verdict, "worse");
  const same = project({ core: [30, 29, 28, 27, 10, 9, 8] });
  const r = effect(gardenReport(same.root, same.gov, { now: NOW }));
  assert.equal(r.verdict, "no change");
  assert.match(r.why, /4 → 3/);
});

test("too early: fewer than garden.rule_min_days since the rule, or fewer than garden.rule_min_events before it", () => {
  const recent = project({ addedDaysAgo: 5, core: [9, 8, 7, 6, 1] });
  const r = effect(gardenReport(recent.root, recent.gov, { now: NOW }));
  assert.equal(r.verdict, "too early");
  assert.match(r.why, /5 day/);
  const sparse = project({ core: [30, 25] });
  const s = effect(gardenReport(sparse.root, sparse.gov, { now: NOW }));
  assert.equal(s.verdict, "too early");
  assert.match(s.why, /2 event/);
  // The thresholds come from governance.json.
  const tuned = project({ core: [30, 25, 1] });
  const gov = { ...tuned.gov, garden: { ...tuned.gov.garden, rule_min_events: 2, rule_min_days: 1, rule_window_days: 10 } };
  const t = effect(gardenReport(tuned.root, gov, { now: NOW }));
  assert.equal(t.window_days, 10);
  // Window of 10 days: before is [30d, 20d), so the denials 30 and 25 days ago fall in it.
  assert.equal(t.before.events, 2);
  assert.equal(t.after.events, 0);
  assert.equal(t.verdict, "effective");
});

test("events outside the windows, in other components or older than the window are not counted", () => {
  const { root, gov } = project({ core: [60, 45, 35, 30, 25], other: [30, 10, 5] });
  const r = effect(gardenReport(root, gov, { now: NOW }));
  assert.equal(r.before.events, 3);
  assert.equal(r.after.events, 0);
  // --since does not change the windows, only which rules are listed (those added in the period).
  assert.deepEqual(effect(gardenReport(root, gov, { now: NOW, since: "30d" })).before, r.before);
  assert.equal(gardenReport(root, gov, { now: NOW, since: "10d" }).rules.items.length, 0);
  // --component keeps the rules that reach it.
  assert.equal(gardenReport(root, gov, { now: NOW, component: "billing" }).rules.items.length, 0);
  assert.equal(gardenReport(root, gov, { now: NOW, component: "core" }).rules.items.length, 1);
});

test("a rule no longer in rules.json is attributed by the scope of the change request that added it", () => {
  const { root, gov } = project({ core: [30, 29, 28, 5], rules: { rules: [] } });
  write(root, "changes/archived/CR-0007-rule/change.md", '---\nid: CR-0007\ntitle: Rule\ntype: structural\nstatus: implemented\nscope: ["src/core/**"]\nclosed_at: 2026-10-12T00:00:00Z\n---\n# Rule\n');
  const r = effect(gardenReport(root, gov, { now: NOW }));
  assert.deepEqual(r.components, ["core"]);
  assert.equal(r.components_from, "change scope");
});

test("the text report has a rules section and --json carries it; the same inputs give the same output", () => {
  const { root, gov } = project({ core: [35, 30, 25, 22, 10] });
  const text = renderGarden(gardenReport(root, gov, { now: NOW }));
  assert.match(text, /Rules \(/);
  assert.match(text, /AR-2 \(CR-0007/);
  assert.match(text, /effective/);
  assert.deepEqual(gardenReport(root, gov, { now: NOW }), gardenReport(root, gov, { now: NOW }));
  const none = project({ rules: { rules: [] } });
  writeJson(path.join(none.root, PATHS.baseline), { ...readJsonc(path.join(none.root, PATHS.baseline)), history: [] });
  assert.match(renderGarden(gardenReport(none.root, none.gov, { now: NOW })), /No architecture rule was added/);
  const home = mkdtempSync(path.join(os.tmpdir(), "agd-rule-effect-home-"));
  const json = spawnSync(process.execPath, [CLI, "garden", "--json", "--cwd", root], { encoding: "utf8", env: { ...process.env, AGD_HOME: home, AGD_STATE_DIR: home } });
  assert.equal(json.status, 0, json.stderr);
  assert.ok(JSON.parse(json.stdout).rules.items.some((r) => r.rule === "AR-2"));
});
