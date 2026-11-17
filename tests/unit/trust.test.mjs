// Trust before parallelism: per-component trust from repository data only, the level it gives (parallel, solo,
// restricted), what `agd plan`, `agd garden` and the CI say about it, and restricted_components as human-only paths.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_GOVERNANCE, PATHS, loadGovernance, parseGovernance } from "../../tools/agd/lib/config.mjs";
import { approveChange, createChange } from "../../tools/agd/lib/changes.mjs";
import { gardenReport, renderGarden } from "../../tools/agd/lib/garden.mjs";
import { renderPlan } from "../../tools/agd/lib/plan.mjs";
import { evaluateEdit } from "../../tools/agd/lib/policy.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { changeTrust, componentLevel, hasVerificationLever, trustReport } from "../../tools/agd/lib/trust.mjs";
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
const commit = (root, message) => {
  git(root, "add", "-A");
  git(root, "commit", "-qm", message);
};
const archived = (root, fields) => {
  const lines = Object.entries(fields).map(([k, v]) => `${k}: ${Array.isArray(v) ? `[${v.map((x) => `"${x}"`).join(", ")}]` : v}`);
  write(root, `changes/archived/${fields.id}-x/change.md`, `---\n${lines.join("\n")}\n---\n# ${fields.title ?? fields.id}\n`);
};
const setGov = (root, patch) => {
  const file = path.join(root, PATHS.governance);
  const gov = readJsonc(file);
  for (const [k, v] of Object.entries(patch)) gov[k] = v && typeof v === "object" && !Array.isArray(v) ? { ...gov[k], ...v } : v;
  writeJson(file, gov);
  return loadGovernance(root);
};

const COMPONENTS = {
  components: [
    { id: "billing", description: "Invoices", paths: ["src/billing/**"] },
    { id: "core", description: "Domain core", paths: ["src/core/**"] },
    { id: "web", description: "Web", paths: ["src/web/**"] },
  ],
};

/**
 * billing: four implemented CRs, one clean (CR-0001) and one per way of not being clean: waived (CR-0002), --ack
 * (CR-0003), reverted (CR-0004); plus a withdrawn one (CR-0005), outside the sample. core: three clean ones.
 * web: one implemented and one rejected (below min_crs).
 */
function project() {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-trust-")), "repo");
  initProject(root, { name: "trust", owners: ["@owner"] });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Tester");
  git(root, "config", "user.email", "t@example.com");
  write(root, "docs/architecture/components.json", JSON.stringify(COMPONENTS, null, 2));
  const clean = (id, scope, days, extra = {}) => archived(root, { id, title: id, type: "feature", status: "implemented", scope: [scope], criteria_met: ["AC-1"], closed_at: ago(days), ...extra });
  clean("CR-0001", "src/billing/**", 10);
  clean("CR-0002", "src/billing/**", 9, { criteria_waived: ["AC-2"] });
  clean("CR-0003", "src/billing/api/**", 8);
  clean("CR-0004", "src/billing/**", 7);
  archived(root, { id: "CR-0005", title: "CR-0005", type: "feature", status: "withdrawn", scope: ["src/billing/**"], closed_at: ago(6) });
  clean("CR-0006", "src/core/**", 5);
  clean("CR-0007", "src/core/**", 4);
  clean("CR-0008", "src/core/**", 3);
  clean("CR-0009", "src/web/**", 2, { criteria_waived: ["AC-2"] });
  archived(root, { id: "CR-0010", title: "CR-0010", type: "feature", status: "rejected", scope: ["src/web/**"], closed_at: ago(1) });
  const baseline = readJsonc(path.join(root, PATHS.baseline));
  writeJson(path.join(root, PATHS.baseline), {
    ...baseline,
    status: "accepted",
    version: "1.1.0",
    history: [{ version: "1.1.0", change: "CR-0003", title: "x", at: ago(8), by: "Owner", files: [], ids: { added: [], changed: [], removed: [], rewritten: [] }, acknowledged: ["FR-1 rewritten"] }],
  });
  commit(root, "init");
  write(root, "src/billing/invoice.ts", "export const a = 1;\n");
  commit(root, "feat: invoice\n\nChange-Request: CR-0004");
  git(root, "revert", "--no-edit", "HEAD");
  return { root, gov: loadGovernance(root) };
}

const row = (report, id) => report.components.find((c) => c.component === id);

test("trust: clean / total over the component's implemented change requests, with the reason for each one that is not clean", () => {
  const { root, gov } = project();
  const report = trustReport(root, gov);
  const billing = row(report, "billing");
  assert.equal(billing.total, 4);
  assert.equal(billing.clean, 1);
  assert.equal(billing.trust, 0.25);
  assert.equal(billing.level, "restricted");
  const why = Object.fromEntries(billing.evidence.map((e) => [e.cr, e]));
  assert.equal(why["CR-0001"].clean, true);
  assert.deepEqual(why["CR-0001"].reasons, []);
  assert.match(why["CR-0002"].reasons.join(), /waived AC-2/);
  assert.match(why["CR-0003"].reasons.join(), /--ack/);
  assert.match(why["CR-0004"].reasons.join(), /revert/);
  assert.equal(why["CR-0005"], undefined, "a withdrawn change request is not in the sample");
  const core = row(report, "core");
  assert.deepEqual([core.trust, core.clean, core.total], [1, 3, 3]);
  assert.equal(core.level, "solo", "trusted, but no verification lever: solo");
  // Same inputs, same output.
  assert.deepEqual(trustReport(root, gov), report);
});

test("trust: rejected and withdrawn change requests are design decisions, outside the sample entirely", () => {
  const { root, gov } = project();
  archived(root, { id: "CR-0012", title: "x", type: "feature", status: "rejected", scope: ["src/core/**"], closed_at: ago(0.5) });
  archived(root, { id: "CR-0013", title: "x", type: "feature", status: "withdrawn", scope: ["src/core/**"], closed_at: ago(0.4) });
  const core = row(trustReport(root, gov), "core");
  assert.deepEqual([core.trust, core.clean, core.total], [1, 3, 3]);
  assert.ok(core.evidence.every((e) => e.status === "implemented"));
  // min_crs counts implemented change requests only: two dropped ones never lift a component out of unknown.
  const four = setGov(root, { trust: { min_crs: 4 } });
  assert.equal(row(trustReport(root, four), "core").trust, null);
});

test("trust: below trust.min_crs it is unknown, never low; unknown is solo", () => {
  const { root, gov } = project();
  const web = row(trustReport(root, gov), "web");
  assert.equal(web.total, 1);
  assert.equal(web.trust, null);
  assert.equal(web.level, "solo");
  const lower = setGov(root, { trust: { min_crs: 1 } });
  const known = row(trustReport(root, lower), "web");
  assert.equal(known.trust, 0);
  assert.equal(known.level, "restricted");
});

test("trust: the window keeps recent change requests, and reaches back to the last min_crs when it holds fewer", () => {
  const { root } = project();
  // Three days: only CR-0008, CR-0009, CR-0010 closed in it; core has one in the window, so its last three count.
  const narrow = setGov(root, { trust: { window_days: 3.5 } });
  const report = trustReport(root, narrow);
  assert.deepEqual(row(report, "core").evidence.map((e) => e.cr), ["CR-0008", "CR-0007", "CR-0006"]);
  // billing has four implemented in 90 days; with min_crs 2 and an 8.5-day window, only CR-0004 and CR-0003 count.
  const two = setGov(root, { trust: { window_days: 8.5, min_crs: 2 } });
  const b = row(trustReport(root, two), "billing");
  assert.deepEqual(b.evidence.map((e) => e.cr), ["CR-0004", "CR-0003"]);
  assert.equal(b.trust, 0);
  // An old change request leaves the window once there are enough recent ones.
  assert.equal(row(trustReport(root, two, { now: Date.now() + 200 * DAY }), "billing").total, 2, "the last min_crs when the window is empty");
});

test("trust: with verification.require_evidence a met criterion without evidence is not clean", () => {
  const { root } = project();
  archived(root, { id: "CR-0011", title: "x", type: "feature", status: "implemented", scope: ["src/web/**"], criteria_met: ["AC-1"], criteria_evidence: ["AC-1=npm test: 3 passed"], closed_at: ago(0.5) });
  const off = loadGovernance(root);
  assert.ok(row(trustReport(root, off), "core").evidence.every((e) => e.clean), "evidence ignored when not required");
  const on = setGov(root, { verification: { require_evidence: true } });
  const report = trustReport(root, on);
  const core = row(report, "core");
  assert.equal(core.clean, 0);
  assert.match(core.evidence[0].reasons.join(), /AC-1 met without evidence/);
  assert.equal(row(report, "web").evidence.find((e) => e.cr === "CR-0011").clean, true);
});

test("levels: parallel needs trust >= parallel_min and a verification lever; restricted is below solo_min", () => {
  const gov = DEFAULT_GOVERNANCE;
  const lever = { ...gov, ci: { ...gov.ci, verification_command: "npm test" } };
  const cli = { ...gov, verification: { ...gov.verification, control_cli: "node tools/control.mjs" } };
  assert.equal(hasVerificationLever(gov), false);
  assert.equal(hasVerificationLever(lever), true);
  assert.equal(hasVerificationLever(cli), true);
  assert.equal(componentLevel(lever, 0.8), "parallel");
  assert.equal(componentLevel(cli, 1), "parallel");
  assert.equal(componentLevel(gov, 1), "solo");
  assert.equal(componentLevel(lever, 0.79), "solo");
  assert.equal(componentLevel(lever, 0.5), "solo");
  assert.equal(componentLevel(lever, 0.49), "restricted");
  assert.equal(componentLevel(lever, null), "solo");
  const custom = { ...lever, trust: { ...gov.trust, parallel_min: 0.6, solo_min: 0.3 } };
  assert.equal(componentLevel(custom, 0.6), "parallel");
  assert.equal(componentLevel(custom, 0.35), "solo");
  assert.deepEqual(gov.trust, { window_days: 90, min_crs: 3, parallel_min: 0.8, solo_min: 0.5 });
  assert.deepEqual(gov.restricted_components, []);
  assert.equal(gov.runtime.trust_gate, true);
});

/** An approved change request whose scope reaches the given globs. */
function approved(root, gov, scope) {
  const cr = createChange(root, gov, { title: "Next", type: "patch", scope, acceptance: [{ ids: ["ADR-0001"], text: "It works." }] });
  return approveChange(root, gov, cr.id, { by: "Owner" });
}

test("agd plan: one line per component the scope reaches, and a single parallel-delegation line", () => {
  const { root, gov } = project();
  const cr = approved(root, gov, ["src/billing/**", "src/core/**"]);
  const plan = renderPlan(root, gov, cr.id);
  assert.match(plan, /## Trust/);
  assert.match(plan, /- billing: restricted \(trust 0\.25, 1 of 4 change requests clean\)/);
  assert.match(plan, /small steps/);
  assert.match(plan, /- core: solo \(trust 1\.00, 3 of 3 change requests clean\)/);
  assert.match(plan, /Parallel delegation: not allowed \(component billing is restricted\)/);
  assert.equal(plan.split("Parallel delegation:").length, 2, "a single line");
  assert.equal(renderPlan(root, gov, cr.id), plan, "deterministic");

  const lever = setGov(root, { ci: { verification_command: "npm test" } });
  const core = approved(root, lever, ["src/core/**"]);
  const allowed = renderPlan(root, lever, core.id);
  assert.match(allowed, /- core: parallel \(trust 1\.00/);
  assert.match(allowed, /Parallel delegation: allowed/);
  assert.ok(!/small steps/.test(allowed));

  const web = approved(root, lever, ["src/web/**"]);
  assert.match(renderPlan(root, lever, web.id), /- web: solo \(trust unknown: 1 implemented change request, fewer than trust\.min_crs 3\)/);
  assert.match(renderPlan(root, lever, web.id), /Parallel delegation: not allowed \(component web is solo\)/);
});

test("changeTrust: the components a change request reaches, and the first one below parallel", () => {
  const { root, gov } = project();
  const cr = approved(root, gov, ["src/core/**", "src/billing/**"]);
  const t = changeTrust(root, gov, cr);
  assert.deepEqual(t.components.map((c) => c.component), ["billing", "core"]);
  assert.equal(t.parallel, false);
  assert.equal(t.blocking.component, "billing");
});

test("restricted_components: their paths become human-only through the effective governance", () => {
  const { root } = project();
  const gov = setGov(root, { restricted_components: ["billing"] });
  assert.ok(gov.human_only_paths.includes("src/billing/**"));
  assert.ok(!gov.human_only_paths.includes("src/core/**"));
  const denied = evaluateEdit(gov, "src/billing/invoice.ts", { agent: "gentle-ai-worker" });
  assert.equal(denied.effect, "deny");
  assert.equal(denied.code, "AGD_HUMAN_ONLY");
  assert.match(denied.message, /restricted_components/);
  assert.notEqual(evaluateEdit(gov, "src/core/model.ts", { agent: "gentle-ai-worker" }).effect, "deny");
  // Without components (a governance read at a Git ref), nothing is added; an unknown name is reported by verify.
  assert.ok(!parseGovernance(JSON.stringify({ schema_version: 1, restricted_components: ["billing"] })).human_only_paths.includes("src/billing/**"));
  const unknown = setGov(root, { restricted_components: ["nope"] });
  assert.ok(verifyProject(root, unknown).report.warnings.some((w) => w.code === "RESTRICTED_COMPONENT_UNKNOWN"));
});

test("garden: a trust and a level column, and the narrowing steps for restricted components, in order", () => {
  const { root, gov } = project();
  const report = gardenReport(root, gov, {});
  assert.equal(row(report, "billing").trust.level, "restricted");
  assert.equal(row(report, "billing").trust.value, 0.25);
  assert.equal(row(report, "web").trust.value, null);
  const narrow = report.narrowing.find((n) => n.component === "billing");
  assert.ok(narrow);
  assert.deepEqual(narrow.steps.map((s) => s.step), ["allow_only rule", "narrower scope", "contract", "restricted_components"]);
  assert.match(narrow.steps[3].edit, /"restricted_components": \["billing"\]/);
  assert.ok(!report.narrowing.some((n) => n.component === "core"));
  const text = renderGarden(report);
  assert.match(text, /component\s+score\s+trust\s+level/);
  assert.match(text, /billing\s+\d+\s+0\.25\s+restricted/);
  assert.match(text, /web\s+\d+\s+unknown\s+solo/);
  assert.match(text, /Narrow road/);
  const home = mkdtempSync(path.join(os.tmpdir(), "agd-trust-home-"));
  const json = spawnSync(process.execPath, [CLI, "garden", "--json", "--cwd", root], { encoding: "utf8", env: { ...process.env, AGD_HOME: home, AGD_STATE_DIR: home } });
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).components.find((c) => c.component === "billing").trust.level, "restricted");
});

test("verify --diff warns TRUST_RESTRICTED_COMPONENT for code in a restricted component, tolerated by default", () => {
  const { root } = project();
  assert.ok(DEFAULT_GOVERNANCE.ci.tolerated_warnings.includes("TRUST_RESTRICTED_COMPONENT"));
  git(root, "checkout", "-q", "-b", "feature");
  write(root, "src/billing/tax.ts", "export const t = 1;\n");
  write(root, "src/core/x.ts", "export const x = 1;\n");
  commit(root, "feat: tax");
  const gov = loadGovernance(root);
  const report = verifyDiff(root, gov, { base: "main", branch: "feature", strict: true }).report;
  const w = report.warnings.find((x) => x.code === "TRUST_RESTRICTED_COMPONENT");
  assert.ok(w, JSON.stringify(report));
  assert.match(w.message, /billing/);
  assert.match(w.message, /src\/billing\/tax\.ts/);
  assert.ok(!/src\/core/.test(w.message));
  assert.ok(!report.errors.some((e) => e.code === "TRUST_RESTRICTED_COMPONENT"));
});
