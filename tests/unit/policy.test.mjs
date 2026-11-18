import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_GOVERNANCE, PATHS } from "../../tools/agd/lib/config.mjs";
import { globToRegExp, literalPrefix, matchGlob } from "../../tools/agd/lib/glob.mjs";
import { classifyRoute, evaluateEdit, evaluateShell, formatModelRef, modelMatches, parseModelRef, shouldBlock } from "../../tools/agd/lib/policy.mjs";

const gov = DEFAULT_GOVERNANCE;

test("glob matching", () => {
  assert.ok(matchGlob("docs/product/requirements.md", "docs/product/**"));
  assert.ok(matchGlob("src/a/b/c.py", "src/**"));
  assert.ok(matchGlob("src/x.py", "src/*.py"));
  assert.ok(!matchGlob("src/a/x.py", "src/*.py"));
  assert.ok(matchGlob("a/b/c.md", "**/*.md"));
  assert.ok(matchGlob("c.md", "**/*.md"));
  assert.ok(matchGlob("changes/proposed/CR-0001-x/review.md", "changes/proposed/*/review.md"));
  assert.ok(matchGlob("x.ts", "*.{ts,js}"));
  assert.ok(!matchGlob("docs/productx/a.md", "docs/product/**"));
  assert.equal(literalPrefix("docs/product/**"), "docs/product/");
  assert.equal(literalPrefix(".github/CODEOWNERS"), ".github/CODEOWNERS");
  assert.ok(globToRegExp("a.b").test("a.b") && !globToRegExp("a.b").test("aXb"));
});

test("model references and matching", () => {
  assert.deepEqual(parseModelRef("openai/gpt-6.1-sol#high"), { providerID: "openai", id: "gpt-6.1-sol", variant: "high" });
  assert.deepEqual(parseModelRef("opencode-go/glm-5.3-flash"), { providerID: "opencode-go", id: "glm-5.3-flash", variant: undefined });
  assert.equal(parseModelRef("nope"), null);
  assert.equal(formatModelRef({ providerID: "openai", id: "gpt-6.1-sol", variant: "high" }), "openai/gpt-6.1-sol#high");
  assert.equal(formatModelRef({ providerID: "f", id: "m", variant: "default" }), "f/m");
  const sol = { providerID: "openai", id: "gpt-6.1-sol", variant: "high" };
  assert.ok(modelMatches(sol, "openai/gpt-6.1-sol"), "no variant in policy accepts any variant");
  assert.ok(modelMatches(sol, "openai/gpt-6.1-sol#high"));
  assert.ok(!modelMatches(sol, "openai/gpt-6.1-sol#medium"));
  assert.ok(!modelMatches(sol, "openai/gpt-6.1-terra"));
  assert.ok(modelMatches({ providerID: "openai", id: "x" }, "openai/x#default"));
});

test("route classification and blocking", () => {
  const models = {
    mode: "enforce",
    unmapped_agents: "observe",
    auxiliary_agents: ["title"],
    roles: { impl: { models: ["opencode-go/glm-5.3-flash", "openai/gpt-6.1-terra"] }, empty: { models: [] } },
    agents: { "gentle-ai-worker": "impl", broken: "empty" },
  };
  const sol = { providerID: "openai", id: "gpt-6.1-sol" };
  const glm = { providerID: "opencode-go", id: "glm-5.3-flash" };
  assert.equal(classifyRoute(models, { agent: "gentle-ai-worker", model: glm }).status, "compliant");
  const v = classifyRoute(models, { agent: "gentle-ai-worker", model: sol });
  assert.equal(v.status, "violation");
  assert.deepEqual(v.expected, models.roles.impl.models);
  assert.ok(shouldBlock(models, v));
  assert.equal(classifyRoute(models, { agent: "title", model: sol }).status, "auxiliary");
  assert.equal(classifyRoute(models, { agent: "gentle-ai-worker", model: sol, kind: "compaction" }).status, "auxiliary");
  const unmapped = classifyRoute(models, { agent: "build", model: sol });
  assert.equal(unmapped.status, "unmapped");
  assert.ok(!shouldBlock(models, unmapped));
  assert.ok(shouldBlock({ ...models, unmapped_agents: "deny" }, unmapped));
  assert.ok(!shouldBlock({ ...models, mode: "correct" }, v), "correct mode never blocks");
  assert.equal(classifyRoute(models, { agent: "broken", model: sol }).status, "invalid-policy");
});

test("edit governance", () => {
  assert.equal(evaluateEdit(gov, "docs/product/requirements.md").code, "AGD_NORMATIVE");
  assert.equal(evaluateEdit(gov, "docs/architecture/adr/ADR-0002-x.md").code, "AGD_NORMATIVE");
  assert.equal(evaluateEdit(gov, "changes/approved/CR-0001-x/change.md").code, "AGD_HUMAN_ONLY");
  assert.equal(evaluateEdit(gov, ".engineering/models.json").code, "AGD_HUMAN_ONLY");
  assert.equal(evaluateEdit(gov, ".opencode/plugins/agd-guard.js").code, "AGD_HUMAN_ONLY");
  assert.equal(evaluateEdit(gov, "changes/proposed/CR-0001-x/drafts/docs/product/requirements.md").effect, null);
  assert.equal(evaluateEdit(gov, "src/app.py").effect, null);
  assert.equal(evaluateEdit(gov, null).effect, null, "paths outside the project are not governed here");
  const strict = { ...gov, runtime: { ...gov.runtime, implementation_edits: "require-active-change" } };
  assert.equal(evaluateEdit(strict, "src/app.py").code, "AGD_NO_ACTIVE_CHANGE");
  assert.equal(evaluateEdit(strict, "src/app.py", { activeChange: { id: "CR-0001" }, activeChangeApproved: true }).effect, null);
});

test("shell governance", () => {
  const deny = (cmd) => assert.equal(evaluateShell(gov, cmd).effect, "deny", `expected deny: ${cmd}`);
  const allow = (cmd) => assert.equal(evaluateShell(gov, cmd).effect, null, `expected allow: ${cmd}`);
  allow("npm test");
  allow("cat docs/product/requirements.md");
  allow("grep -n FR-001 docs/product/requirements.md | head -5");
  allow("git diff -- docs/architecture/");
  allow("node .engineering/agd/agd.mjs context FR-001 && npm test");
  allow("node .engineering/agd/agd.mjs change new 'Add enrichment' --type feature");
  allow("node .engineering/agd/agd.mjs change draft CR-0002 docs/product/requirements.md");
  allow("node .engineering/agd/agd.mjs change digest CR-0002");
  allow("node .engineering/agd/agd.mjs plan CR-0002");
  deny("node .engineering/agd/agd.mjs change close CR-0002 --met all");
  allow("jq '.components[] | select(.refs | length > 1)' docs/architecture/components.json");
  allow("cat docs/product/requirements.md 2>&1 > /dev/null");
  deny("echo x > docs/architecture/x.md");
  deny("echo x >> docs/product/business-rules.md");
  deny("sed -i 's/a/b/' docs/product/requirements.md");
  deny("cat new.md | tee docs/contracts/api.md");
  deny("cp /tmp/x .engineering/models.json");
  deny("git checkout -- docs/product/requirements.md");
  deny("cd docs/architecture && rm ADR-0001-x.md");
  deny("mv changes/proposed/CR-0001-x changes/approved/");
  deny("node .engineering/agd/agd.mjs change approve CR-0001 --by bot");
  deny("node .engineering/agd/agd.mjs change approve CR-0001 --ack");
  deny("agd change promote CR-0001 --ack");
  deny("agd change promote CR-0001");
  deny("FOO=1 node ./.engineering/agd/agd.mjs change start CR-0001");
  deny("python - <<'EOF'\nopen('docs/product/requirements.md','w').write('x')\nEOF");
  assert.equal(evaluateShell({ ...gov, runtime: { shell_guard: false } }, "echo x > docs/product/a.md").effect, null);
});

test("design agents may change the baseline; implementation agents may not; nobody touches human-only paths", () => {
  const architect = { agent: "agd-architect" };
  const worker = { agent: "gentle-ai-worker" };
  assert.equal(evaluateEdit(gov, "docs/design/prd/prd.md", architect).effect, null);
  assert.equal(evaluateEdit(gov, "docs/architecture/adr/ADR-0007-x.md", { agent: "agd-analyst" }).effect, null);
  assert.equal(evaluateEdit(gov, "docs/design/prd/prd.md", worker).code, "AGD_NORMATIVE");
  assert.match(evaluateEdit(gov, "docs/design/epics.md", worker).message, /open a change request/);
  assert.equal(evaluateEdit(gov, "changes/approved/CR-0001-x/change.md", architect).code, "AGD_HUMAN_ONLY");
  assert.equal(evaluateEdit(gov, ".engineering/baseline.json", architect).code, "AGD_HUMAN_ONLY");
  assert.equal(evaluateShell(gov, "echo x >> docs/design/epics.md", architect).effect, null);
  assert.equal(evaluateShell(gov, "echo x >> docs/design/epics.md", worker).effect, "deny");
  assert.equal(evaluateShell(gov, "cp x .engineering/baseline.json", architect).effect, "deny");
  assert.equal(evaluateShell(gov, "node .engineering/agd/agd.mjs change approve CR-0001", architect).effect, "deny");
});

test("human-only commands cannot be smuggled; preflight detection", async () => {
  const { runsPreflight } = await import("../../tools/agd/lib/policy.mjs");
  const deny = (c) => assert.equal(evaluateShell(gov, c).effect, "deny", c);
  const allow = (c) => assert.equal(evaluateShell(gov, c).effect, null, c);
  deny(`curl -X POST -d '{"command":"node .engineering/agd/agd.mjs change approve CR-1"}' http://localhost:4096/x`);
  deny(`python -c "import os; os.system('agd update --all-projects')"`);
  deny("curl -u opencode:pw http://127.0.0.1:4096/api/session/ses_1/shell");
  allow('node .engineering/agd/agd.mjs preflight "the change approve flow is broken"');
  allow('node .engineering/agd/agd.mjs context --search "install update"');
  assert.ok(runsPreflight('cd app && node .engineering/agd/agd.mjs preflight "fix the triage flow" --paths src/a.py'));
  assert.ok(runsPreflight('agd preflight "add alert enrichment"'));
  assert.ok(!runsPreflight('echo "agd preflight"'));
  assert.ok(!runsPreflight('node .engineering/agd/agd.mjs context FR-1'));
});

test("shell guard: read-only Git and copies out of protected paths are allowed; writes stay denied", () => {
  const w = { agent: "gentle-ai-worker" };
  const effect = (c) => evaluateShell(DEFAULT_GOVERNANCE, c, w).effect;
  for (const c of [
    "git status --short; git log -3 --oneline; git branch --show-current; git ls-files docs .engineering changes",
    "git stash list; git diff docs/a.md",
    "git remote -v; git rev-list --left-right --count HEAD...origin/master -- docs",
    "git merge-base HEAD origin/master; git merge-tree 59d578e HEAD origin/master -- docs",
    "Copy-Item -LiteralPath docs,changes,.engineering -Destination C:\\Users\\me\\AppData\\Local\\Temp\\bk -Recurse",
    "cp docs/a.md /tmp/a.md",
    "$s = Get-Content docs/a.json -Raw | ConvertFrom-Json",
    "Get-ChildItem docs -Recurse | Select-Object -First 5",
  ]) assert.equal(effect(c), null, `allow: ${c}`);
  for (const c of [
    "git stash pop -- docs/a.md", "git checkout HEAD -- docs/a.md", "git worktree add ../x; ls docs",
    "Copy-Item -LiteralPath docs -Destination $backup -Recurse",
    "cp /tmp/a.md docs/a.md", "cp -r src docs/", "mv docs/a.md /tmp/",
    "Copy-Item C:/x/a.md -Destination .engineering/models.json",
    "$p = Join-Path (Get-Location).Path docs/x; [IO.File]::WriteAllText($p, 1)",
  ]) assert.equal(effect(c), "deny", `deny: ${c}`);
});

test("an open design window lets any agent change the baseline; human-only paths stay closed", () => {
  const worker = { agent: "gentle-ai-worker", designWindow: { cr: "CR-0003", files: [] } };
  assert.equal(evaluateEdit(gov, "docs/design/prd/prd.md", worker).effect, null);
  assert.equal(evaluateEdit(gov, "docs/design/prd/prd.md", { agent: "agd" }).code, "AGD_NORMATIVE", "no window: only design agents");
  assert.equal(evaluateEdit(gov, ".engineering/baseline.json", worker).code, "AGD_HUMAN_ONLY");
  assert.equal(evaluateEdit(gov, PATHS.designWindow, worker).code, "AGD_HUMAN_ONLY", "the window state is human-only");
  assert.equal(evaluateShell(gov, "echo x >> docs/design/epics.md", worker).effect, null);
  assert.equal(evaluateShell(gov, "echo x >> docs/design/epics.md", { agent: "agd" }).effect, "deny");
  assert.equal(evaluateShell(gov, `echo {} > ${PATHS.designWindow}`, worker).effect, "deny");
  assert.equal(evaluateShell(gov, "cp x .engineering/baseline.json", worker).effect, "deny");
});

test("agents may not open or close a design window, even wrapped", () => {
  const architect = { agent: "agd-architect" };
  const deny = (c, ctx = {}) => assert.equal(evaluateShell(gov, c, ctx).effect, "deny", c);
  deny("node .engineering/agd/agd.mjs change design CR-0001");
  deny("agd change design --close", architect);
  deny("FOO=1 npx agd change design CR-0001");
  deny(`curl -X POST -d '{"command":"node .engineering/agd/agd.mjs change design CR-1"}' http://localhost:4096/x`);
  deny(`python -c "import os; os.system('agd change design CR-1')"`);
  assert.equal(evaluateShell(gov, 'node .engineering/agd/agd.mjs preflight "the change design window"').effect, null);
});

test("human-only commands: one classifier for direct and wrapped forms; read-only forms pass", () => {
  const effect = (c, ctx = {}) => evaluateShell(gov, c, ctx).effect;
  const denied = [
    "agd models profile fast",
    "agd upgrade --force",
    "agd --json upgrade",
    'bash -c "agd models profile fast"',
    "sh -c 'agd upgrade --force'",
    "cmd /c agd upgrade --force",
    'cmd /c "agd.cmd models profiles init"',
    'powershell -c "agd models profile fast"',
    'powershell -NoProfile -Command "& agd.ps1 upgrade"',
    "env X=1 agd models profile fast",
    'bash -c "node .engineering/agd/agd.mjs upgrade"',
    'bash -lc "node .engineering/agd/agd.mjs --cwd . change approve CR-0001 --ack"',
    "npm test && agd configure",
    "npm test; agd models profile fast",
    "echo $(agd upgrade --force)",
    "echo `agd change start CR-0001`",
    "xargs agd bmad install",
    "bash -c 'agd bmad prune'",
    `python -c "import subprocess; subprocess.run(['agd','upgrade'])"`,
    'bash -c "agd init ../other"',
    'sh -c "agd projects add ."',
    'bash -c "agd docs new prd"',
    `node -e "require('child_process').execSync('agd change close CR-0001 --met all')"`,
  ];
  for (const c of denied) {
    const d = evaluateShell(gov, c);
    assert.equal(d.effect, "deny", `deny: ${c}`);
    assert.equal(d.code, "AGD_HUMAN_COMMAND", c);
    assert.match(d.message, /!agd /, `the denial names the command the user types: ${c}`);
  }
  const allowed = [
    "agd status", "agd verify --strict", "agd context FR-1 --depth 2", 'agd preflight "add alert enrichment" --paths src/a.py',
    "agd plan CR-0001", "agd change show CR-0001", "agd change list", "agd change digest CR-0001", "agd change",
    'agd change new "Add enrichment" --type feature --scope "src/**"', "agd change draft CR-0001 docs/product/business-rules.md",
    'agd change adr CR-0001 "Use ports"', "agd models profile", "agd models check --json", "agd models show", "agd limits --json",
    "agd usage --since 7d", "agd routing report", "agd doctor", "agd arch check", "agd docs", "agd bmad status", "agd --cwd . status", "agd --help",
    'bash -c "agd status && agd models profile"', "env X=1 agd verify", 'sh -c "node .engineering/agd/agd.mjs change digest CR-0001"',
    'git commit -m "fix: agd is slower than before"', "cat .opencode/agents/agd.md", "ls harness/opencode/plugins/agd-guard.js",
  ];
  for (const c of allowed) assert.equal(effect(c), null, `allow: ${c}`);
  assert.equal(effect("agd frobnicate"), "deny", "an unknown subcommand run directly stays denied");
  assert.equal(effect('bash -c "agd docs new prd"', { designWindow: { cr: "CR-0001", files: [] } }), null, "docs new inside a design window");
});

test("human-command denials keep the original arguments in the suggested !agd command", () => {
  const msg = (c) => evaluateShell(gov, c).message;
  assert.match(msg("node .engineering/agd/agd.mjs metrics --baseline --force"), /!agd metrics --baseline --force$/);
  assert.match(msg('agd change approve CR-0002 --note "looks good"'), /!agd change approve CR-0002 --note "looks good"$/);
  assert.match(msg("agd ci import --file runs.json"), /!agd ci import --file runs\.json$/);
  assert.match(msg("agd metrics --baseline"), /metrics baseline/, "the categories name the baseline too");
  // A close the agent may not run: the human's command keeps the criteria and replays, without --by agent.
  const close = msg('agd change close CR-0009 --by agent --met all --replay "AC-1=check a"');
  assert.match(close, /!agd change close CR-0009 --met all --replay "AC-1=check a"$/);
});

test("default human-only paths cover the agents' own governance; older governance files keep them", async () => {
  const { parseGovernance } = await import("../../tools/agd/lib/config.mjs");
  const owned = [".opencode/agents/agd.md", ".opencode/skills/engineering-preflight/SKILL.md", ".opencode/plugins/agd-guard.js", ".opencode/plugins/other.js",
    ".opencode/commands/x.md", ".opencode/opencode.jsonc", ".github/workflows/ci.yml", ".github/workflows/engineering-gates.yml", ".github/CODEOWNERS"];
  for (const f of owned) assert.equal(evaluateEdit(gov, f).code, "AGD_HUMAN_ONLY", f);
  for (const f of ["changes/approved/CR-0001-x/change.md", "changes/archived/x.md", ".engineering/models.json", ".claude/settings.json"]) assert.equal(evaluateEdit(gov, f).code, "AGD_HUMAN_ONLY", `kept: ${f}`);
  const older = parseGovernance(JSON.stringify({ schema_version: 1, human_only_paths: ["changes/approved/**", "secrets/**"] }));
  assert.ok(older.human_only_paths.includes("secrets/**") && older.human_only_paths.includes("changes/approved/**"), "the project's own list is kept");
  for (const f of owned) assert.equal(evaluateEdit(older, f).code, "AGD_HUMAN_ONLY", `merged: ${f}`);
  assert.equal(evaluateEdit(older, ".claude/settings.json").effect, null, "paths the project removed and agd does not own stay removed");
  assert.equal(new Set(older.human_only_paths).size, older.human_only_paths.length, "no duplicates");
  assert.equal(evaluateShell(gov, "rm -rf .opencode/plugins").effect, "deny");
  assert.equal(evaluateShell(gov, "echo x >> .github/workflows/ci.yml").effect, "deny");
});

test("git: staging and committing protected paths is allowed; anything that writes the working tree is not", () => {
  const effect = (c) => evaluateShell(gov, c, { agent: "agd" }).effect;
  for (const c of [
    "git add docs changes .engineering/baseline.json",
    "git add -A changes/approved docs",
    'git commit -m "docs: approve CR-0001" -m "Change-Request: CR-0001"',
    'git commit -m "docs: approve CR-0001" -- docs changes .engineering/baseline.json',
    'git add docs changes .engineering/baseline.json && git commit -m "docs: approve CR-0001" -m "Change-Request: CR-0001"',
    "git status --short docs", "git diff --stat -- docs .engineering/baseline.json", "git log -3 -- docs", "git show HEAD:docs/product/business-rules.md",
  ]) assert.equal(effect(c), null, `allow: ${c}`);
  for (const c of [
    "git checkout HEAD~1 -- docs", "git checkout -- .engineering/baseline.json", "git restore docs/product/business-rules.md", "git reset --hard HEAD~1 -- docs",
    "git apply docs/x.patch", "git stash push docs", "git clean -fd docs", "git rm docs/product/business-rules.md", "git mv docs/a.md docs/b.md",
    "git add docs && git checkout HEAD~1 -- docs",
  ]) assert.equal(effect(c), "deny", `deny: ${c}`);
});

test("preflight detection: help, an empty or a too-short request do not count; declared paths and IDs are read", async () => {
  const { preflightDeclaration, runsPreflight } = await import("../../tools/agd/lib/policy.mjs");
  for (const c of ["agd preflight --help", "agd preflight -h", "agd preflight", 'agd preflight ""', 'agd preflight "x"', 'agd preflight "fix it"', "agd preflight --paths src/a.py",
    'agd preflight "add alert enrichment" --help', 'echo "agd preflight add alert enrichment"']) assert.ok(!runsPreflight(c), `does not count: ${c}`);
  assert.ok(runsPreflight("node .engineering/agd/agd.mjs preflight add alert enrichment"));
  assert.deepEqual(preflightDeclaration('cd app && agd preflight "add alert enrichment" --paths src/a.py,src/b/ --ids FR-1,BR-2 --paths=tests/a.test.js'), {
    request: "add alert enrichment",
    paths: ["src/a.py", "src/b/", "tests/a.test.js"],
    ids: ["FR-1", "BR-2"],
  });
  assert.equal(preflightDeclaration("agd status"), null);
  assert.equal(DEFAULT_GOVERNANCE.runtime.preflight_ttl_hours, 4);
});

test("design_window_role: used only while a design window is open; without the key nothing changes", async () => {
  const { agentRule } = await import("../../tools/agd/lib/policy.mjs");
  const { chainFor } = await import("../../tools/agd/lib/profiles.mjs");
  const { effectiveModelRows } = await import("../../tools/agd/lib/routing.mjs");
  const models = {
    mode: "enforce",
    roles: { orchestration: { models: ["openai/gpt-6.1-terra"] }, architecture: { models: ["anthropic/claude-opus-5-5"] } },
    agents: { agd: "orchestration", "gentle-ai-worker": "orchestration" },
    design_window_role: { agd: "architecture", ghost: "architecture", "gentle-ai-worker": "missing-role" },
  };
  const window = { cr: "CR-0001", files: [] };
  const opus = { providerID: "anthropic", id: "claude-opus-5-5" };
  const terra = { providerID: "openai", id: "gpt-6.1-terra" };
  assert.equal(agentRule(models, "agd").role, "orchestration");
  assert.deepEqual(agentRule(models, "agd", { designWindow: window }), { role: "architecture", models: ["anthropic/claude-opus-5-5"] });
  assert.equal(agentRule(models, "gentle-ai-worker", { designWindow: window }).role, "orchestration", "a role that does not exist is ignored");
  assert.equal(agentRule(models, "ghost", { designWindow: window }), null, "the key never maps an agent the policy does not govern");
  assert.equal(chainFor(models, "agd", { designWindow: window }).role, "architecture");
  assert.equal(chainFor(models, "agd").role, "orchestration");
  assert.equal(classifyRoute(models, { agent: "agd", model: opus }).status, "violation");
  const inside = classifyRoute(models, { agent: "agd", model: opus, designWindow: window });
  assert.deepEqual([inside.status, inside.role], ["compliant", "architecture"]);
  assert.equal(classifyRoute(models, { agent: "agd", model: terra, designWindow: window }).status, "compliant", "a session still on the usual model is not blocked");
  const { design_window_role: _, ...plain } = models;
  assert.equal(agentRule(plain, "agd", { designWindow: window }).role, "orchestration");
  const rows = (w) => effectiveModelRows(models, [{ id: "agd", model: terra }, { id: "build" }], { designWindow: w }).join("\n");
  assert.match(rows(null), /agd\s+orchestration\s+openai\/gpt-6\.1-terra\s+\(design window: architecture\)/);
  assert.match(rows(window), /agd\s+architecture\s.*design window CR-0001 open/);
  assert.doesNotMatch(rows(null), /build/);
});
