// CLI honesty: help lists what the code reads, commands say what they write, read-only commands write nothing.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { HELP, parseArgs } from "../../tools/agd/agd.mjs";
import { changeDiff, createChange, draftFile } from "../../tools/agd/lib/changes.mjs";
import { loadGovernance } from "../../tools/agd/lib/config.mjs";
import { BOOLEAN_FLAGS, agdArguments, classifyAgd, evaluateShell } from "../../tools/agd/lib/policy.mjs";
import { availableModels } from "../../tools/agd/lib/routing.mjs";
import { doctorProject, initProject } from "../../tools/agd/lib/scaffold.mjs";
import { installExtras, launcherPath, opencodeDebugAgents, refreshSkillRegistry, registerTuiPlugin } from "../../tools/agd/lib/stack.mjs";
import { resolveOpencodeBin } from "../host/run.mjs";

const CLI = path.resolve("tools/agd/agd.mjs");
const tmp = (prefix = "agd-cli-") => mkdtempSync(path.join(os.tmpdir(), prefix));

/** Run the CLI in a subprocess; machine state stays inside `home`. */
function agd(args, { cwd = process.cwd(), home = tmp("agd-home-") } = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env: { ...process.env, AGD_HOME: home, AGD_STATE_DIR: home, AGD_BIN_DIR: path.join(home, "bin") } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, home };
}

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function project({ branch } = {}) {
  const root = path.join(tmp("agd-cli-project-"), "repo");
  initProject(root, { name: "cli", owners: ["@owner"] });
  if (branch) {
    git(root, "init", "-q", "-b", branch);
    git(root, "config", "user.name", "Tester");
    git(root, "config", "user.email", "t@example.com");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "init");
  }
  return { root, gov: loadGovernance(root) };
}

test("preflight: a request shorter than three words runs but warns that it does not unlock editing", () => {
  const { root } = project();
  const short = agd(["preflight", "Implement CR-0002"], { cwd: root });
  assert.equal(short.status, 0, short.stderr);
  assert.match(short.stdout + short.stderr, /⚠ .*2 words.*at least 3.*does not unlock editing/);
  const enough = agd(["preflight", "implement the CR-0002 removal"], { cwd: root });
  assert.equal(enough.status, 0, enough.stderr);
  assert.doesNotMatch(enough.stdout + enough.stderr, /does not unlock editing/);
});

function sources(dir, pattern) {
  const out = [];
  for (const e of readdirSync(dir)) {
    const full = path.join(dir, e);
    if (statSync(full).isDirectory()) out.push(...sources(full, pattern));
    else if (pattern.test(e)) out.push(full);
  }
  return out;
}

const mentions = (flag) => new RegExp(`--${flag}(?![\\w-])`).test(HELP);

test("help cannot drift: every flag the CLI reads is documented, and every documented flag is read", () => {
  const source = readFileSync(CLI, "utf8");
  const read = new Set([...source.matchAll(/\bflags\.([A-Za-z]\w*)/g), ...source.matchAll(/\bflags\["([\w-]+)"\]/g)].map((m) => m[1]));
  assert.ok(read.size > 40, "the flag scan found the CLI's flags");
  assert.deepEqual([...read].filter((f) => !mentions(f)).sort(), [], "flags read by agd.mjs but absent from `agd help`");
  const documented = new Set([...HELP.matchAll(/--([a-z][\w-]*)/g)].map((m) => m[1]));
  assert.deepEqual([...documented].filter((f) => !read.has(f)).sort(), [], "flags in `agd help` that no code reads");
  assert.deepEqual([...BOOLEAN_FLAGS].filter((f) => !read.has(f)).sort(), [], "boolean flags that no code reads");
  assert.ok(!BOOLEAN_FLAGS.has("yes"), "the dead --yes flag is gone");
});

test("help documents every AGD_ environment variable the code reads", () => {
  const files = [...sources(path.resolve("tools/agd"), /\.mjs$/), ...sources(path.resolve("harness/opencode"), /\.(js|mjs|ts|tsx)$/), ...sources(path.resolve("tests/host"), /\.mjs$/)];
  const read = new Set();
  for (const f of files) for (const m of readFileSync(f, "utf8").matchAll(/\benv(?:\.|\[")(AGD_[A-Z0-9_]+)/g)) read.add(m[1]);
  for (const name of ["AGD_HOME", "AGD_STATE_DIR", "AGD_BIN_DIR", "AGD_OPENCODE_BIN", "AGD_HOST_TEST", "AGD_GUARD_QUIET"]) assert.ok(read.has(name), `${name} is read somewhere`);
  assert.deepEqual([...read].filter((v) => !HELP.includes(v)).sort(), [], "environment variables read by the code but absent from `agd help`");
});

test("help states values and aliases: --risk values, update --check, usage --group-by, --cwd/-C, docs assess", () => {
  assert.match(HELP, /--risk low\|medium\|high/);
  assert.match(HELP, /--check[^\n]*alias of --dry-run/);
  assert.match(HELP, /usage \[--since 7d\] \[--group-by model\|agent\|role\|day\|session\]/);
  assert.match(HELP, /--by[^\n]*alias of --group-by/);
  assert.match(HELP, /--cwd <dir>, -C <dir>/);
  assert.equal(HELP.match(/--cwd/g).length, 1, "--cwd is documented once, under global options");
  assert.match(HELP, /docs \[assess\]/);
});

test("-C <dir> is --cwd for the CLI and for the guard's classifier", () => {
  assert.deepEqual(parseArgs(["-C", "some/dir", "status"]), { positionals: ["status"], flags: { cwd: "some/dir" } });
  assert.deepEqual(agdArguments(["-C", "some/dir", "change", "approve", "CR-0001"]).positionals, ["change", "approve", "CR-0001"]);
  assert.equal(classifyAgd(["-C", ".", "change", "approve", "CR-0001"]).kind, "human");
  assert.equal(classifyAgd(["-C", ".", "status"]).kind, "agent");
  const gov = loadGovernance(project().root);
  assert.equal(evaluateShell(gov, "agd -C . status").effect, null);
  assert.equal(evaluateShell(gov, "agd -C . upgrade").code, "AGD_HUMAN_COMMAND");
});

test("init: next steps follow the single-agent flow, name the registry file, and never refresh the skill registry in silence", () => {
  const target = path.join(tmp(), "new-project");
  const r = agd(["init", target, "--no-bmad", "--no-skill-registry"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /git commit -m "chore: add agd governance"/);
  assert.match(r.stdout, /opencode\s+# the default agent is agd: ask it to bootstrap the baseline/);
  assert.doesNotMatch(r.stdout.slice(r.stdout.indexOf("Next:")), /agd-architect|Tab →/, "no agent switching in the next steps");
  const registry = path.join(r.home, "projects.json");
  assert.ok(r.stdout.includes(registry), "prints where the machine registry entry was written");
  assert.deepEqual(JSON.parse(readFileSync(registry, "utf8")).projects, [path.resolve(target)]);
  assert.match(r.stdout, /skipped "gentle-ai skill-registry refresh" \(--no-skill-registry\)/);
});

test("skill registry refresh is visible: announced, reported, skippable, and never fatal", () => {
  const run = (options) => {
    const lines = [];
    const result = refreshSkillRegistry("/p", { log: (l) => lines.push(l), ...options });
    return { result, text: lines.join("\n") };
  };
  const ok = run({ find: () => "/bin/gentle-ai", spawn: () => ({ status: 0, stdout: "", stderr: "" }) });
  assert.equal(ok.result, "refreshed");
  assert.match(ok.text, /^→ gentle-ai skill-registry refresh[^\n]*skills/, "one line before: what and why");
  assert.match(ok.text, /✓ skill registry refreshed/);

  const failed = run({ find: () => "/bin/gentle-ai", spawn: () => ({ status: 3, stdout: "", stderr: "registry locked\nmore" }) });
  assert.equal(failed.result, "failed");
  assert.match(failed.text, /⚠ gentle-ai skill-registry refresh failed \(registry locked\)/);

  const crashed = run({ find: () => "/bin/gentle-ai", spawn: () => { throw new Error("spawn EPERM"); } });
  assert.equal(crashed.result, "failed", "a crash of the helper never fails the command");
  assert.match(crashed.text, /spawn EPERM/);

  let spawned = false;
  const missing = run({ find: () => null, spawn: () => (spawned = true) });
  assert.equal(missing.result, "missing");
  assert.match(missing.text, /gentle-ai is not on PATH[\s\S]*gentle-ai skill-registry refresh/);
  const skipped = run({ skip: true, find: () => "/bin/gentle-ai", spawn: () => (spawned = true) });
  assert.equal(skipped.result, "skipped");
  assert.equal(spawned, false);
});

test("install --dry-run names the launcher and the global OpenCode config edit, and writes neither", () => {
  const binDir = path.join(tmp(), "bin");
  const configDir = tmp("agd-oc-");
  const harness = path.resolve(".");
  const plugin = path.join(harness, "harness", "opencode", "tui", "agd-models");
  const lines = [];
  installExtras({ binDir, harness, configDir, dryRun: true, log: (l) => lines.push(l) });
  const text = lines.join("\n");
  assert.ok(text.includes(`would write the agd launcher ${launcherPath(binDir)}`), text);
  assert.ok(text.includes(`would add ${plugin} to "plugins" in ${path.join(configDir, "cli.json")}`), text);
  assert.equal(existsSync(binDir), false, "the dry run writes no launcher");
  assert.deepEqual(readdirSync(configDir), [], "the dry run writes no config");

  // Without OpenCode the config directory is unknown: the dry run still says what the install will edit.
  const unknown = [];
  installExtras({ binDir, harness, configDir: null, dryRun: true, log: (l) => unknown.push(l) });
  assert.match(unknown.join("\n"), /would add .*agd-models to "plugins" in cli\.json/);

  const real = [];
  installExtras({ binDir, harness, configDir, log: (l) => real.push(l) });
  assert.ok(existsSync(launcherPath(binDir)));
  assert.deepEqual(JSON.parse(readFileSync(path.join(configDir, "cli.json"), "utf8")).plugins, [plugin]);
  assert.match(real.join("\n"), /agd launcher: .*\n.*agd-models registered in /);
});

test("TUI plugin registration backs up a config with comments before rewriting it; strict JSON needs no backup", () => {
  const plugin = path.resolve("harness/opencode/tui/agd-models");
  const dir = tmp("agd-oc-");
  const file = path.join(dir, "cli.json");
  const original = '{\n  // my plugins\n  "plugins": ["other"],\n}\n';
  writeFileSync(file, original);
  const dry = registerTuiPlugin(plugin, dir, { dryRun: true });
  assert.deepEqual({ changed: dry.changed, comments: dry.comments, key: dry.key }, { changed: true, comments: true, key: "plugins" });
  assert.equal(readFileSync(file, "utf8"), original, "the dry run leaves the file alone");
  const done = registerTuiPlugin(plugin, dir);
  assert.match(path.basename(done.backup), /^cli\.json\.bak-\d{8}T\d{9}Z$/);
  assert.equal(readFileSync(done.backup, "utf8"), original, "the backup keeps the comments");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).plugins, ["other", plugin]);
  assert.equal(registerTuiPlugin(plugin, dir).changed, false);

  const strict = tmp("agd-oc-");
  writeFileSync(path.join(strict, "cli.json"), JSON.stringify({ plugins: ["other"] }));
  assert.equal(registerTuiPlugin(plugin, strict).backup, null);
  assert.deepEqual(readdirSync(strict), ["cli.json"]);

  const lines = [];
  const commented = tmp("agd-oc-");
  writeFileSync(path.join(commented, "cli.json"), original);
  installExtras({ binDir: path.join(tmp(), "bin"), harness: path.resolve("."), configDir: commented, dryRun: true, log: (l) => lines.push(l) });
  assert.match(lines.join("\n"), /comments[^\n]*\.bak-<timestamp>/);
});

test("the OpenCode that read-only commands spawn is told to keep the guard's audit log quiet", () => {
  // `node models --standalone` / `node debug agents --standalone` run these files: they stand in for OpenCode.
  const dir = tmp("agd-fake-oc-");
  writeFileSync(path.join(dir, "models"), 'console.log("fixture/quiet-" + process.env.AGD_GUARD_QUIET);\n');
  writeFileSync(path.join(dir, "debug"), 'console.log(JSON.stringify([{ id: "quiet-" + process.env.AGD_GUARD_QUIET }]));\n');
  assert.deepEqual([...availableModels(dir, process.execPath)], ["fixture/quiet-1"]);
  assert.deepEqual(opencodeDebugAgents(dir, process.execPath), [{ id: "quiet-1" }]);
});

test("usage: --group-by groups, --by stays as its alias, an unknown key names the flag", () => {
  const { root } = project();
  mkdirSync(path.join(root, ".engineering/local"), { recursive: true });
  writeFileSync(path.join(root, ".engineering/local/usage.jsonl"), JSON.stringify({ ts: new Date().toISOString(), event: "usage", agent: "agd", model: "m/x", input: 10, output: 5, reasoning: 0, cost: 0 }) + "\n");
  const grouped = agd(["usage", "--group-by", "agent", "--json", "--cwd", root]);
  assert.equal(grouped.status, 0, grouped.stderr);
  assert.deepEqual([JSON.parse(grouped.stdout).by, JSON.parse(grouped.stdout).rows[0].key], ["agent", "agd"]);
  assert.equal(JSON.parse(agd(["usage", "--by", "day", "--json", "-C", root]).stdout).by, "day");
  const bad = agd(["usage", "--group-by", "nope", "--cwd", root]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /--group-by model\|agent\|role\|day\|session/);
});

test("--json: status, change list and change show print stable fields", () => {
  const { root, gov } = project();
  const cr = createChange(root, gov, { title: "Add enrichment", type: "feature", scope: ["src/**"] });
  const json = (...args) => {
    const r = agd([...args, "--json", "--cwd", root]);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const status = json("status");
  assert.deepEqual(Object.keys(status), ["project", "baseline", "routing_mode", "active_change", "design_window", "changes"]);
  assert.deepEqual([status.project, status.active_change, status.design_window], ["cli", null, null]);
  assert.deepEqual(status.changes, [{ id: cr.id, state: "proposed", type: "feature", title: "Add enrichment", promoted: false }]);
  assert.deepEqual(json("change", "list"), [{ id: cr.id, state: "proposed", type: "feature", title: "Add enrichment" }]);
  assert.deepEqual(json("change", "list", "--state", "approved"), []);
  const shown = json("change", "show", cr.id);
  assert.deepEqual(Object.keys(shown), ["id", "state", "dir", "meta", "drafts", "text"]);
  assert.deepEqual([shown.id, shown.state, shown.meta.title], [cr.id, "proposed", "Add enrichment"]);
  assert.match(shown.text, /^---\n/);
});

test("change new refuses a --risk outside low|medium|high", () => {
  const { root } = project();
  const bad = agd(["change", "new", "Risky", "--risk", "extreme", "--cwd", root]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /low, medium, high/);
  assert.equal(agd(["change", "new", "Careful", "--risk", "high", "--cwd", root]).status, 0);
});

for (const branch of ["main", "master"]) {
  test(`change diff prints the normative diff a CR would accept, with "${branch}" as the default branch`, () => {
    const { root, gov } = project({ branch });
    git(root, "checkout", "-qb", "feature");
    const cr = createChange(root, gov, { title: "Rules", type: "feature", scope: ["src/**"], introduces: ["BR-1"], acceptance: [{ ids: ["BR-1"], text: "Validated." }] });
    appendFileSync(path.join(root, "docs/product/business-rules.md"), "\n## BR-1: Validate before incident\n- Status: accepted\n");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "docs: rule");
    mkdirSync(path.join(root, "docs/design/prd"), { recursive: true });
    writeFileSync(path.join(root, "docs/design/prd/prd.md"), "# PRD\n\nUntracked line.\n");
    const d = changeDiff(root, gov, cr.id);
    assert.deepEqual(d.files, ["docs/design/prd/prd.md", "docs/product/business-rules.md"]);
    assert.match(d.base, new RegExp(`^${branch} \\(merge base [0-9a-f]{7,}\\)$`));
    assert.match(d.text, /^\+## BR-1: Validate before incident$/m, "committed on the branch");
    assert.match(d.text, /^\+Untracked line\.$/m, "a new file Git does not track yet");
    const cli = agd(["change", "diff", cr.id, "--cwd", root]);
    assert.equal(cli.status, 0, cli.stderr);
    assert.match(cli.stdout, new RegExp(`^Diff of ${cr.id}: 2 normative file\\(s\\) its approval would accept, against ${branch} `));
    assert.match(cli.stdout, /^\+## BR-1: Validate before incident$/m);
    assert.equal(git(root, "status", "--porcelain", "--", "docs/product"), "", "read-only");
  });
}

test("change diff with drafts compares each draft with the baseline file it would replace", () => {
  const { root, gov } = project({ branch: "main" });
  const cr = createChange(root, gov, { title: "Rules", type: "feature", scope: ["src/**"], introduces: ["BR-1"], acceptance: [{ ids: ["BR-1"], text: "Validated." }] });
  const { draft } = draftFile(root, gov, cr.id, "docs/product/business-rules.md");
  appendFileSync(path.join(root, draft), "\n## BR-1: Validate before incident\n- Status: accepted\n");
  const d = changeDiff(root, gov, cr.id);
  assert.deepEqual(d.files, ["docs/product/business-rules.md"]);
  assert.equal(d.base, "the baseline files its drafts replace");
  assert.match(d.text, /^\+## BR-1: Validate before incident$/m);
});

test("change diff is a read-only command agents may run", () => {
  const gov = loadGovernance(project().root);
  assert.equal(classifyAgd(["change", "diff", "CR-0001"]).kind, "agent");
  assert.equal(evaluateShell(gov, "node .engineering/agd/agd.mjs change diff CR-0001").effect, null);
  assert.match(HELP, /change diff <CR>/);
});

test("host test launcher: resolves the real OpenCode executable on Windows, plain `opencode` elsewhere", () => {
  const root = path.join("C:", "npm", "node_modules");
  const exe = path.join(root, "@opencode", "cli", "bin", "opencode.exe");
  assert.deepEqual(resolveOpencodeBin({ env: { AGD_OPENCODE_BIN: "/x/opencode" }, platform: "win32" }), { bin: "/x/opencode", source: "AGD_OPENCODE_BIN" });
  assert.deepEqual(resolveOpencodeBin({ env: {}, platform: "linux" }), { bin: "opencode", source: "PATH" });
  const fromNpm = resolveOpencodeBin({ env: {}, platform: "win32", npmRoot: () => root, onPath: () => [], exists: (f) => f === exe });
  assert.deepEqual(fromNpm, { bin: exe, source: "global npm root" });
  // npm's shim directory holds node_modules next to opencode.cmd.
  const fromPath = resolveOpencodeBin({ env: {}, platform: "win32", npmRoot: () => null, onPath: () => [path.join("C:", "npm", "opencode.cmd")], exists: (f) => f === exe });
  assert.deepEqual(fromPath, { bin: exe, source: "next to opencode on PATH" });
  const none = resolveOpencodeBin({ env: {}, platform: "win32", npmRoot: () => root, onPath: () => [], exists: () => false });
  assert.equal(none.bin, null);
  assert.deepEqual(none.tried, [exe]);
  assert.equal(JSON.parse(readFileSync("package.json", "utf8")).scripts["test:host"], "node tests/host/run.mjs");
});

test("doctor: the guard plugin and the generated OpenCode config are checked against the managed copies; uv only with BMAD", () => {
  const { root } = project();
  const by = (checks) => Object.fromEntries(checks.map((c) => [c.name, c]));
  let uvAsked = false;
  const fresh = by(doctorProject(root, { hasUv: () => (uvAsked = true) }));
  assert.equal(fresh["guard-plugin"].status, "pass");
  assert.equal(fresh["opencode-config"].status, "pass");
  assert.equal(fresh.uv, undefined, "no BMAD, no uv check");
  assert.equal(uvAsked, false);

  appendFileSync(path.join(root, ".opencode/plugins/agd-guard.js"), "\n// local edit\n");
  appendFileSync(path.join(root, ".opencode/opencode.jsonc"), "\n// local edit\n");
  const edited = by(doctorProject(root, { hasUv: () => true }));
  assert.equal(edited["guard-plugin"].status, "warn");
  assert.match(edited["guard-plugin"].message, /agd upgrade/);
  assert.equal(edited["opencode-config"].status, "warn");
  assert.match(edited["opencode-config"].message, /agd configure/);

  mkdirSync(path.join(root, "_bmad/_config"), { recursive: true });
  writeFileSync(path.join(root, "_bmad/_config/manifest.yaml"), "installation:\n  version: 6.12.4\n");
  const noUv = by(doctorProject(root, { hasUv: () => false })).uv;
  assert.equal(noUv.status, "warn");
  assert.match(noUv.message, /uv is not on PATH[\s\S]*BMAD/);
  assert.equal(by(doctorProject(root, { hasUv: () => true })).uv.status, "pass");
});

test("prompts: one question at a time, no hardcoded default branch, no step an agent cannot execute", () => {
  const read = (f) => readFileSync(path.resolve("harness/opencode", f), "utf8");
  const prompts = sources(path.resolve("harness"), /\.md$/).map((f) => [f, readFileSync(f, "utf8")]);
  for (const [f, text] of prompts) {
    assert.doesNotMatch(text, /in batches|por lotes/i, `${f}: questions are asked one at a time`);
    assert.doesNotMatch(text, /git diff (main|master)\b/, `${f}: no hardcoded default branch`);
  }
  assert.match(read("agents/agd-analyst.md"), /one at a time, each with (your|a) recommended answer/);
  assert.match(read("commands/bootstrap.md"), /de una en una[^\n]*respuesta que recomiendas/);
  for (const f of ["agents/agd-reviewer.md", "commands/aprobar.md"]) {
    assert.match(read(f), /agd\.mjs change digest/, f);
    assert.match(read(f), /agd\.mjs change diff/, f);
  }
  assert.doesNotMatch(read("commands/documentacion.md"), /Delega a/);
  assert.match(read("commands/documentacion.md"), /\/disenar/);
  assert.match(read("commands/implementar.md"), /contrato de delegación/);
  assert.match(read("commands/implementar.md"), /agd\.mjs plan CR-XXXX/);
});

test("template examples use the ID form BMAD writes (FR-1, not FR-001)", () => {
  for (const f of ["requirements.md", "business-rules.md", "non-functional.md"]) {
    const text = readFileSync(path.resolve("template/docs/product", f), "utf8");
    assert.doesNotMatch(text, /\b(FR|BR|NFR)-0\d/, f);
    assert.match(text, /## (FR|BR|NFR)-1: /, f);
  }
});
