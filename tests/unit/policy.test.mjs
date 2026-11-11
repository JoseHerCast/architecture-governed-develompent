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
  assert.ok(runsPreflight('cd app && node .engineering/agd/agd.mjs preflight "fix" --paths src/a.py'));
  assert.ok(runsPreflight('agd preflight "x"'));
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
