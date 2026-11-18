// The CI gate: strict mode with a tolerated list, the human-set verification command, the base branch's CLI
// in the workflow, and the traceability warnings about unmapped code.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_GOVERNANCE, PATHS, loadGovernance, parseGovernance } from "../../tools/agd/lib/config.mjs";
import { createChange } from "../../tools/agd/lib/changes.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { readJsonc, writeJson } from "../../tools/agd/lib/util.mjs";
import { runVerification, verifyDiff, verifyProject } from "../../tools/agd/lib/verify.mjs";

const CLI = path.resolve("tools/agd/agd.mjs");
const WORKFLOW = readFileSync(path.resolve("harness/github/workflows/engineering-gates.yml"), "utf8");

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function project(governance = {}) {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-gate-")), "repo");
  initProject(root, { name: "gate", owners: ["@owner"], bmad: false });
  setGovernance(root, governance);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Tester");
  git(root, "config", "user.email", "t@example.com");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  return { root, gov: loadGovernance(root) };
}

function setGovernance(root, patch) {
  const file = path.join(root, PATHS.governance);
  writeJson(file, { ...readJsonc(file), ...patch });
}

const write = (root, rel, text) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const codes = (list) => list.map((x) => x.code).sort();
const cli = (root, ...args) => spawnSync(process.execPath, [CLI, ...args, "--cwd", root], { encoding: "utf8" });

test("ci defaults reach projects whose governance.json predates the key", () => {
  const gov = parseGovernance(JSON.stringify({ schema_version: 1, project: "old", change_control: { trivial_max_changed_lines: 10 } }));
  assert.equal(gov.ci.verification_command, "");
  assert.deepEqual(gov.ci.tolerated_warnings, DEFAULT_GOVERNANCE.ci.tolerated_warnings);
  for (const code of ["CR_ACCEPTANCE_MISSING", "CR_SCOPE_MISSING", "CR_ACCEPTANCE_MALFORMED", "CR_OPEN_QUESTIONS", "HUMAN_ONLY_CHANGED", "CR_WITHOUT_SCOPE"]) {
    assert.ok(gov.ci.tolerated_warnings.includes(code), code);
  }
  assert.ok(!gov.ci.tolerated_warnings.includes("OWNERS_PLACEHOLDER"));
});

test("ci.tolerated_warnings is additive: new default codes reach old projects; ci.strict_warnings removes codes", () => {
  // A governance.json written by an older agd init lists the full old array, without SUPPRESSION_ADDED.
  const oldList = DEFAULT_GOVERNANCE.ci.tolerated_warnings.filter((c) => c !== "SUPPRESSION_ADDED");
  const old = parseGovernance(JSON.stringify({ schema_version: 1, project: "old", ci: { tolerated_warnings: [...oldList, "RULE_UNSUPPORTED_FILES"] } }));
  assert.ok(old.ci.tolerated_warnings.includes("SUPPRESSION_ADDED"), "a new default code is tolerated without editing the project");
  assert.ok(old.ci.tolerated_warnings.includes("RULE_UNSUPPORTED_FILES"), "a code the project adds stays tolerated");
  assert.deepEqual(old.ci.strict_warnings, []);
  const strict = parseGovernance(JSON.stringify({ schema_version: 1, project: "s", ci: { strict_warnings: ["SUPPRESSION_ADDED"] } }));
  assert.ok(!strict.ci.tolerated_warnings.includes("SUPPRESSION_ADDED"));
  assert.ok(strict.ci.tolerated_warnings.includes("HUMAN_ONLY_CHANGED"));

  // End to end, with the governance of the base ref: --strict fails only when the project made the code strict.
  const run = (ci) => {
    const { root } = project({ ci });
    git(root, "checkout", "-qb", "feature");
    write(root, "src/a.ts", "// @ts-ignore\nexport const a = 1;\n");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "feat: a");
    return verifyDiff(root, loadGovernance(root), { base: "main", branch: "feature", strict: true }).report;
  };
  const tolerated = run({ tolerated_warnings: oldList });
  assert.ok(codes(tolerated.warnings).includes("SUPPRESSION_ADDED"));
  assert.ok(!codes(tolerated.errors).includes("SUPPRESSION_ADDED"));
  assert.ok(codes(run({ tolerated_warnings: oldList, strict_warnings: ["SUPPRESSION_ADDED"] }).errors).includes("SUPPRESSION_ADDED"));
});

test("strict mode promotes project warnings except the tolerated ones", () => {
  const { root } = project({ owners: ["@your-github-user"] });
  const gov = loadGovernance(root);
  // A proposed change request that is still incomplete is normal work in progress.
  createChange(root, gov, { title: "Work in progress", type: "feature" });
  const plain = verifyProject(root, gov).report;
  assert.deepEqual(plain.errors, []);
  for (const code of ["OWNERS_PLACEHOLDER", "BASELINE_NOT_ACCEPTED", "CR_SCOPE_MISSING", "CR_ACCEPTANCE_MISSING"]) assert.ok(codes(plain.warnings).includes(code), code);

  const strict = verifyProject(root, gov, { strict: true }).report;
  assert.deepEqual(codes(strict.errors), ["OWNERS_PLACEHOLDER"]);
  for (const code of ["BASELINE_NOT_ACCEPTED", "CR_SCOPE_MISSING", "CR_ACCEPTANCE_MISSING"]) assert.ok(codes(strict.warnings).includes(code), code);

  const none = { ...gov, ci: { ...gov.ci, tolerated_warnings: [] } };
  assert.deepEqual(verifyProject(root, none, { strict: true }).report.warnings, [], "an empty list promotes everything");
});

test("strict mode covers the warnings of the diff, judged with the tolerated list of the base ref", () => {
  const { root, gov } = project({ ci: { strict_warnings: ["HUMAN_ONLY_CHANGED", "GOVERNANCE_CHANGED"] } });
  git(root, "checkout", "-qb", "feature");
  // The pull request tolerates its own warning again: it must not count.
  setGovernance(root, { ci: { strict_warnings: [] } });
  git(root, "commit", "-qam", "relax the gate");
  const run = (strict) => verifyDiff(root, loadGovernance(root), { base: "main", branch: "feature", strict }).report;
  assert.deepEqual(codes(run(false).errors), []);
  assert.deepEqual(codes(run(false).warnings), ["GOVERNANCE_CHANGED", "HUMAN_ONLY_CHANGED"]);
  assert.deepEqual(codes(run(true).errors), ["GOVERNANCE_CHANGED", "HUMAN_ONLY_CHANGED"]);
  assert.deepEqual(run(true).warnings, []);

  const r = cli(root, "verify", "--strict", "--diff", "main");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /✗ HUMAN_ONLY_CHANGED/);
  assert.equal(cli(root, "verify", "--diff", "main").status, 0);

  // With the default list on the base, the same kind of diff stays a warning under --strict.
  const d = project();
  git(d.root, "checkout", "-qb", "feature");
  write(d.root, ".github/workflows/other.yml", "name: other\n");
  git(d.root, "add", "-A");
  git(d.root, "commit", "-qm", "workflow");
  const report = verifyDiff(d.root, d.gov, { base: "main", branch: "feature", strict: true }).report;
  assert.deepEqual(report.errors, []);
  assert.deepEqual(codes(report.warnings), ["HUMAN_ONLY_CHANGED"]);
  assert.ok(!gov.ci.tolerated_warnings.includes("HUMAN_ONLY_CHANGED"));
});

const exits = (code) => `node -e "process.exit(${code})"`;

test("verify --checks runs the human-set verification command and fails with VERIFICATION_FAILED", () => {
  const { root, gov } = project();
  assert.deepEqual(runVerification(root, gov, { stdio: "ignore" }), { ok: true, command: "", status: null, source: "working tree" });
  let r = cli(root, "verify", "--checks");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /No verification command configured \(ci\.verification_command/);
  assert.equal(r.stdout.trim().split("\n").length, 1, "one note");

  setGovernance(root, { ci: { verification_command: 'node -e "console.log(require(\'fs\').existsSync(\'.engineering/governance.json\') ? \'ran-from-root\' : \'elsewhere\')"' } });
  mkdirSync(path.join(root, "src"), { recursive: true });
  r = spawnSync(process.execPath, [CLI, "verify", "--checks"], { cwd: path.join(root, "src"), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ran-from-root/, "output is streamed and the command runs from the project root");
  assert.match(r.stdout, /✓ verification command passed/);

  setGovernance(root, { ci: { verification_command: exits(3) } });
  const failed = runVerification(root, loadGovernance(root), { stdio: "ignore" });
  assert.deepEqual({ ok: failed.ok, status: failed.status }, { ok: false, status: 3 });
  r = cli(root, "verify", "--checks");
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /VERIFICATION_FAILED.*exit(ed with)? (code )?3/);
});

test("verify --checks --diff takes the command from the base ref, so a pull request cannot swap it", () => {
  const { root } = project({ ci: { verification_command: exits(0) } });
  git(root, "checkout", "-qb", "feature");
  setGovernance(root, { ci: { verification_command: exits(7) } });
  git(root, "commit", "-qam", "swap the command");
  const working = loadGovernance(root);
  assert.equal(runVerification(root, working, { stdio: "ignore" }).status, 7);
  const fromBase = runVerification(root, working, { base: "main", stdio: "ignore" });
  assert.deepEqual({ ok: fromBase.ok, status: fromBase.status, command: fromBase.command }, { ok: true, status: 0, command: exits(0) });
  assert.match(fromBase.source, /^base ref/);
  assert.equal(cli(root, "verify", "--checks", "--diff", "main").status, 0);
  assert.equal(cli(root, "verify", "--checks").status, 1);

  // First adoption: the base has no governance.json, the working one applies.
  git(root, "checkout", "-q", "--orphan", "empty");
  git(root, "rm", "-rqf", "--cached", ".");
  write(root, "README.md", "hello\n");
  git(root, "add", "README.md");
  git(root, "commit", "-qm", "before agd");
  git(root, "checkout", "-qf", "feature");
  git(root, "merge", "-q", "--allow-unrelated-histories", "-m", "adopt", "empty");
  assert.equal(runVerification(root, working, { base: "empty", stdio: "ignore" }).status, 7);
});

/** The `run:` block of a workflow step, de-indented. */
function stepScript(name) {
  const at = WORKFLOW.indexOf(`- name: ${name}`);
  assert.notEqual(at, -1, `workflow step "${name}"`);
  const step = WORKFLOW.slice(at).split(/\n {6}- /)[0];
  const lines = step.slice(step.indexOf("run: |")).split("\n").slice(1);
  const indent = /^ */.exec(lines[0])[0].length;
  return lines.map((l) => l.slice(indent)).join("\n");
}

test("workflow: the pull-request gate runs the base branch's CLI, strict, plus the verification command", () => {
  assert.match(WORKFLOW, /fetch-depth: 0/);
  const steps = [...WORKFLOW.matchAll(/^ {6}- name: (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(steps, ["Gate CLI from the base branch", "Baseline consistency", "Change control (pull requests)", "Verification command (pull requests)", "Metrics summary (default branch)"]);
  const base = stepScript("Gate CLI from the base branch");
  assert.match(base, /git archive "\$AGD_BASE" \.engineering\/agd/);
  assert.match(base, /::warning::/, "the fallback to the pull request's copy is visible");
  assert.match(base, /AGD_CLI=.*>> "\$GITHUB_ENV"/);
  const runs = [...WORKFLOW.matchAll(/^ {8}run: (node .+)$/gm)].map((m) => m[1]);
  assert.deepEqual(runs, [
    'node "${AGD_CLI:-.engineering/agd/agd.mjs}" verify --strict --cwd "$GITHUB_WORKSPACE"',
    'node "$AGD_CLI" verify --strict --diff "$AGD_BASE" --cwd "$GITHUB_WORKSPACE"',
    'node "$AGD_CLI" verify --checks --diff "$AGD_BASE" --cwd "$GITHUB_WORKSPACE"',
  ]);
  assert.doesNotMatch(WORKFLOW, /run:.*\$\{\{/, "nothing from the event is interpolated into a script");
});

test("workflow: pushes to the default branch publish agd metrics as the job summary, and metrics never fail the job", () => {
  assert.match(WORKFLOW, /^permissions:\n  contents: read\n/m, "no write permission: the summary needs none");
  const at = WORKFLOW.indexOf("- name: Metrics summary (default branch)");
  const step = WORKFLOW.slice(at).split(/\n {6}- /)[0];
  assert.match(step, /if: github\.event_name == 'push' && !cancelled\(\)/, "only on pushes (to main/master), also after a failed gate");
  const script = stepScript("Metrics summary (default branch)");
  assert.match(script, /node "\$\{AGD_CLI:-\.engineering\/agd\/agd\.mjs\}" metrics --markdown --cwd "\$GITHUB_WORKSPACE" >> "\$GITHUB_STEP_SUMMARY"/);
  assert.match(script, /::warning::/, "a failure is visible");
  assert.match(script, /^if ! /m, "and does not fail the job");
});

function posixShell() {
  if (process.platform !== "win32") return "bash";
  // Git for Windows ships bash and tar; a bare "bash" could be the WSL launcher.
  const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout?.trim();
  const bash = exec ? path.resolve(exec, "../../../bin/bash.exe") : null;
  return bash && existsSync(bash) ? bash : null;
}

test("workflow: the base-CLI step materializes the base ref's agd and falls back with a warning", (t) => {
  const bash = posixShell();
  if (!bash || spawnSync(bash, ["-c", "command -v tar"], { encoding: "utf8" }).status !== 0) return t.skip("no POSIX bash with tar on this machine");
  const { root } = project();
  git(root, "checkout", "-qb", "feature");
  // The pull request tampers with its own copy of the judge.
  write(root, ".engineering/agd/agd.mjs", 'console.log("tampered");\n');
  git(root, "commit", "-qam", "tamper");
  const posix = (p) => p.replace(/\\/g, "/");
  const run = (baseRef) => {
    const temp = mkdtempSync(path.join(os.tmpdir(), "agd-runner-"));
    const envFile = path.join(temp, "env");
    writeFileSync(envFile, "");
    const r = spawnSync(bash, ["-e", "-o", "pipefail", "-c", stepScript("Gate CLI from the base branch")], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, AGD_BASE: baseRef, RUNNER_TEMP: posix(temp), GITHUB_ENV: posix(envFile) },
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return { out: r.stdout, cli: /^AGD_CLI=(.+)$/m.exec(readFileSync(envFile, "utf8"))?.[1] };
  };

  const fromBase = run("main");
  assert.doesNotMatch(fromBase.out, /::warning::/);
  assert.notEqual(path.resolve(root, fromBase.cli), path.resolve(root, PATHS.vendoredCli));
  const lf = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  assert.equal(lf(fromBase.cli), lf(CLI), "the base ref's CLI, not the tampered one");
  assert.ok(existsSync(path.join(path.dirname(fromBase.cli), "lib/verify.mjs")), "with its library");
  // The materialized copy judges the pull-request checkout.
  const verify = spawnSync(process.execPath, [fromBase.cli, "verify", "--cwd", root], { cwd: os.tmpdir(), encoding: "utf8" });
  assert.match(verify.stdout, /verify (passed|failed)/, verify.stderr);
  assert.doesNotMatch(verify.stdout, /tampered/);

  // First adoption: the base ref has no agd.
  git(root, "checkout", "-q", "--orphan", "empty");
  git(root, "rm", "-rqf", "--cached", ".");
  write(root, "README.md", "hello\n");
  git(root, "add", "README.md");
  git(root, "commit", "-qm", "before agd");
  git(root, "checkout", "-qf", "feature");
  const fallback = run("empty");
  assert.match(fallback.out, /::warning::.*pull request's own copy/);
  assert.equal(fallback.cli, PATHS.vendoredCli);
});

test("unmapped code uses the gate's notion of governed code; empty and dead components are reported", () => {
  const { root } = project();
  const baseline = path.join(root, PATHS.baseline);
  const components = (list) => writeJson(path.join(root, "docs/architecture/components.json"), { components: list });
  const warnings = () => {
    git(root, "add", "-A");
    return verifyProject(root, loadGovernance(root)).report.warnings;
  };
  const of = (code) => warnings().filter((w) => w.code === code).map((w) => w.message);

  write(root, "src/alerts/a.py", "x = 1\n");
  write(root, "scripts/tool.py", "x = 1\n"); // code outside implementation_paths
  write(root, "notes/readme.txt", "not code\n");
  assert.deepEqual(of("COMPONENTS_EMPTY"), [], "nothing to map against before the baseline is accepted");
  writeJson(baseline, { ...readJsonc(baseline), status: "accepted", version: "1.0.0" });
  assert.equal(of("COMPONENTS_EMPTY").length, 1);
  assert.match(of("COMPONENTS_EMPTY")[0], /2 governed code file\(s\)/);
  assert.deepEqual(of("UNMAPPED_IMPLEMENTATION"), []);

  components([{ id: "alerts", paths: ["src/alerts/**"] }, { id: "ghost", paths: ["src/ghost/**", "lib/ghost/**"] }]);
  assert.deepEqual(of("COMPONENTS_EMPTY"), []);
  assert.equal(of("UNMAPPED_IMPLEMENTATION").length, 1);
  assert.match(of("UNMAPPED_IMPLEMENTATION")[0], /^1 implementation file\(s\).*scripts\/tool\.py/);
  assert.deepEqual(of("COMPONENT_MATCHES_NOTHING").map((m) => /Component (\w+)/.exec(m)[1]), ["ghost"]);

  setGovernance(root, { traceability: { unmapped_implementation: "off" } });
  components([]);
  assert.deepEqual(of("COMPONENTS_EMPTY"), []);
});
