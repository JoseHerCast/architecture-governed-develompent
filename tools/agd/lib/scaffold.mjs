// Installs the harness into a project (init), keeps managed files current (upgrade) and
// regenerates tool configuration from the .engineering/ policy (configure).
//
// Ownership:
//   managed  — shipped by agd, tracked by hash in .engineering/agd.lock.json, replaced on upgrade
//              unless the user modified them (then skipped and reported, or replaced with --force).
//   seeded   — created once from template/, owned by the project afterwards (never overwritten).
//   region   — the <!-- agd:begin --> … <!-- agd:end --> block inside AGENTS.md.
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BMAD_DEFAULTS, bmadStatus, writeBmadOverrides } from "./bmad.mjs";
import { DEFAULT_GOVERNANCE, PATHS, loadGovernance, nonNormativeGlobs } from "./config.mjs";
import { matchAny } from "./glob.mjs";
import { AGD_HUMAN_CHANGE_SUBCOMMANDS } from "./policy.mjs";
import { writeBaselineMetrics } from "./baseline-metrics.mjs";
import { AGD_VERSION, AgdError, contentSha256, ensureDir, fileSha256, parseJsonc, readJsonc, toPosix, writeJson } from "./util.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The harness repository root when running from a clone; null when running a vendored copy. */
export function harnessRoot() {
  const candidate = path.resolve(HERE, "../../..");
  return existsSync(path.join(candidate, "harness")) && existsSync(path.join(candidate, "stack.lock.json")) ? candidate : null;
}

function requireHarness() {
  const h = harnessRoot();
  if (!h) throw new AgdError('This command must run from the harness repository clone (bin/agd), not from a project\'s vendored copy.', { code: "NOT_HARNESS" });
  return h;
}

function walk(dir, base = dir) {
  const out = [];
  for (const e of readdirSync(dir)) {
    const full = path.join(dir, e);
    if (statSync(full).isDirectory()) out.push(...walk(full, base));
    else out.push(toPosix(path.relative(base, full)));
  }
  return out.sort();
}

/** [{ src, dest }] of every managed file copied verbatim. */
export function managedFiles(h) {
  const list = [];
  for (const f of walk(path.join(h, "tools/agd"))) list.push({ src: path.join(h, "tools/agd", f), dest: `.engineering/agd/${f}` });
  list.push({ src: path.join(h, "stack.lock.json"), dest: ".engineering/agd/stack.lock.json" });
  list.push({ src: path.join(h, "harness/policy/engineering-policy.md"), dest: PATHS.policy });
  list.push({ src: path.join(h, "harness/policy/documentation.json"), dest: ".engineering/policy/documentation.json" });
  for (const f of walk(path.join(h, "harness/docs-templates"))) list.push({ src: path.join(h, "harness/docs-templates", f), dest: `.engineering/templates/docs/${f}` });
  list.push({ src: path.join(h, "harness/opencode/plugins/agd-guard.js"), dest: ".opencode/plugins/agd-guard.js" });
  for (const f of walk(path.join(h, "harness/opencode/agents"))) list.push({ src: path.join(h, "harness/opencode/agents", f), dest: `.opencode/agents/${f}` });
  for (const f of walk(path.join(h, "harness/skills"))) list.push({ src: path.join(h, "harness/skills", f), dest: `.opencode/skills/${f}` });
  for (const f of walk(path.join(h, "harness/opencode/commands"))) list.push({ src: path.join(h, "harness/opencode/commands", f), dest: `.opencode/commands/${f}` });
  list.push({ src: path.join(h, "harness/github/workflows/engineering-gates.yml"), dest: ".github/workflows/engineering-gates.yml" });
  return list;
}

/** The single governed agent: designs inside a human-opened design window, implements otherwise. */
export const WINDOW_AGENT = "agd";

/** Design agents get an explicit native allow for the baseline paths, so OpenCode's own permission
 * engine (not only the guard plugin) separates design from implementation. The single `agd` agent gets
 * it too: OpenCode's native deny is final (the guard cannot lift it), so without it the agent could not edit
 * the baseline even inside a design window. Outside a window the guard denies those edits to `agd`. */
export function renderManaged(dest, content, gov) {
  if (!dest.startsWith(".opencode/agents/")) return content;
  const marker = "  # agd:design-allow (rendered from governance.json normative_paths)";
  // Drop a previous rendering (everything between the marker and the end of the front matter).
  const text = content.toString("utf8").replace(new RegExp(`${marker.replace(/[()]/g, "\\$&")}\\n[\\s\\S]*?(?=\\n---)`), marker);
  if (!text.includes(marker)) return content;
  const agent = path.basename(dest, ".md");
  const allow = agent === WINDOW_AGENT || (gov.design_agents ?? []).includes(agent)
    ? (gov.normative_paths ?? []).map((g) => `  - action: edit\n    resource: "${g}"\n    effect: allow`).join("\n")
    : "";
  return Buffer.from(text.replace(marker, allow ? `${marker}\n${allow}` : marker));
}

const AGENTS_BEGIN = "<!-- agd:begin — managed by agd, edits inside this block are overwritten -->";
const AGENTS_END = "<!-- agd:end -->";

export function agentsBlock() {
  return `${AGENTS_BEGIN}
## Architecture-governed development

This repository is governed by an approved engineering baseline. Before any work, follow
\`.engineering/policy/engineering-policy.md\`.

- **Baseline (source of truth):** \`docs/\` — \`docs/design/\` (BMAD: PRD, UX, architecture, epics and
  stories), \`docs/product/\` (business rules), \`docs/architecture/\` (ADRs, components), \`docs/contracts/\`.
  Version in \`.engineering/baseline.json\`.
- **Not normative:** \`odd/\`, \`.atl/\`, \`_bmad-output/\`, \`changes/proposed/\`, \`changes/archived/\`, Engram memories.
- **Default agent \`agd\`** runs the whole flow in one chat: preflight, classify, design inside a change request
  once the user opens its design window, then implement with Gentle AI ODD after the user approves it.
- **Baseline edits** (\`docs/\`) happen only inside a change request: while the user keeps its design window open
  (\`!agd change design CR-XXXX\`), or through the optional design agents (\`agd-analyst\`, \`agd-architect\`).
- **Implementation** must respect the baseline. Before changing behavior: skill \`engineering-preflight\`
  (\`node .engineering/agd/agd.mjs preflight "<request>"\`). If the work needs a design change: skill
  \`engineering-change\`, then stop and ask the user to open a design window (\`!agd change design CR-XXXX\`).
- Never approve anything and never open a design window yourself; a human runs \`agd change design\` and
  \`agd change approve\`.
${AGENTS_END}`;
}

export function upsertRegion(text, block) {
  const start = text.indexOf("<!-- agd:begin");
  const end = text.indexOf(AGENTS_END);
  if (start !== -1 && end !== -1 && end > start) return text.slice(0, start) + block + text.slice(end + AGENTS_END.length);
  return (text.trimEnd() ? `${text.trimEnd()}\n\n` : "") + block + "\n";
}

function deepMergeAppend(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra ?? {})) {
    if (k.startsWith("_") || k.startsWith("$comment")) continue;
    if (Array.isArray(v) && Array.isArray(out[k])) out[k] = [...out[k], ...v];
    else if (v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object") out[k] = deepMergeAppend(out[k], v);
    else out[k] = v;
  }
  return out;
}

export function renderOpencodeConfig(root, gov) {
  const deny = [...gov.human_only_paths, ...gov.normative_paths].map((resource) => ({ action: "edit", resource, effect: "deny" }));
  // The feature map lives under docs/ but is not baseline (agents maintain it): allowed after the deny, unless human-only.
  const sample = (glob) => `${glob.replace(/\/\*\*$/, "")}/entry.md`;
  const allow = nonNormativeGlobs(gov)
    .filter((glob) => matchAny(sample(glob), gov.normative_paths) && !matchAny(sample(glob), gov.human_only_paths))
    .map((resource) => ({ action: "edit", resource, effect: "allow" }));
  let config = {
    $schema: "https://opencode.ai/config.json",
    // One agent runs the whole governed flow (preflight → design window → implementation).
    default_agent: "agd",
    instructions: [PATHS.policy],
    permissions: [...deny, ...allow],
  };
  const extraFile = path.join(root, PATHS.extra);
  if (existsSync(extraFile)) config = deepMergeAppend(config, readJsonc(extraFile));
  if (Array.isArray(config.plugins) && config.plugins.length === 0) delete config.plugins;
  return (
    "// GENERATED by agd from .engineering/governance.json and .engineering/opencode.extra.json.\n" +
    "// Do not edit: run `node .engineering/agd/agd.mjs configure` after changing those files.\n" +
    "// Gentle AI writes its agents to the global OpenCode config; this project file only adds governance.\n" +
    JSON.stringify(config, null, 2) +
    "\n"
  );
}

export function renderClaudeSettings(gov) {
  const deny = [];
  // Claude Code is the conservative path for design sessions (architecture with Opus), so it may edit the
  // baseline like the design agents; human-only paths stay closed.
  for (const g of gov.human_only_paths) deny.push(`Edit(${g})`, `Write(${g})`);
  // `change close` stays denied too: a pattern cannot check "one passing --replay per criterion", so the agent
  // close (change_control.agent_close) exists only in OpenCode, where the guard checks it.
  for (const sub of AGD_HUMAN_CHANGE_SUBCOMMANDS) deny.push(`Bash(node .engineering/agd/agd.mjs change ${sub}:*)`);
  deny.push("Bash(node .engineering/agd/agd.mjs ci:*)");
  deny.push("Bash(node .engineering/agd/agd.mjs metrics --baseline:*)");
  return JSON.stringify({ $comment: "GENERATED by agd configure: governance for Claude Code sessions (same rules as OpenCode).", permissions: { deny } }, null, 2) + "\n";
}

function codeowners(gov) {
  const owners = (gov.owners ?? []).join(" ") || "@your-github-user";
  return [
    "# Reviewers who must approve changes to the engineering baseline and its controls.",
    "# Enable branch protection with 'Require review from Code Owners' for this to be binding.",
    `/docs/product/ ${owners}`,
    `/docs/design/ ${owners}`,
    `/docs/architecture/ ${owners}`,
    `/docs/contracts/ ${owners}`,
    `/changes/approved/ ${owners}`,
    `/changes/archived/ ${owners}`,
    `/.engineering/ ${owners}`,
    `/.github/ ${owners}`,
    `/.opencode/ ${owners}`,
    `/.claude/ ${owners}`,
    "",
  ].join("\n");
}

function readLock(root) {
  const file = path.join(root, PATHS.lock);
  return existsSync(file) ? readJsonc(file) : { files: {} };
}

/** Write a managed file, respecting user modifications recorded in the lock. */
function placeManaged(root, dest, content, lock, nextLock, { force, actions }) {
  const file = path.join(root, dest);
  const known = lock.files?.[dest];
  const existed = existsSync(file);
  if (existed) {
    const current = fileSha256(file);
    if (current === contentSha256(content)) {
      nextLock.files[dest] = current;
      return;
    }
    if (known && current !== known && !force) {
      actions.push({ kind: "skipped-modified", path: dest });
      nextLock.files[dest] = known;
      return;
    }
    if (!known && !force) {
      actions.push({ kind: "skipped-unmanaged", path: dest });
      return;
    }
  }
  ensureDir(path.dirname(file));
  writeFileSync(file, content);
  nextLock.files[dest] = contentSha256(content);
  actions.push({ kind: existed ? "updated" : "created", path: dest });
}

export function configureProject(root, { force = false, lock, nextLock, actions = [] } = {}) {
  const gov = loadGovernance(root);
  const own = !lock;
  lock ??= readLock(root);
  nextLock ??= { ...lock, files: { ...lock.files } };
  placeManaged(root, ".opencode/opencode.jsonc", renderOpencodeConfig(root, gov), lock, nextLock, { force, actions });
  placeManaged(root, ".claude/settings.json", renderClaudeSettings(gov), lock, nextLock, { force, actions });
  if (own) {
    // Standalone `agd configure`: re-render design-agent permissions from the files already in place.
    const dir = path.join(root, ".opencode/agents");
    for (const f of existsSync(dir) ? readdirSync(dir).filter((x) => /^agd(-.*)?\.md$/.test(x)) : []) {
      const dest = `.opencode/agents/${f}`;
      if (lock.files?.[dest] && fileSha256(path.join(root, dest)) !== lock.files[dest] && !force) continue;
      placeManaged(root, dest, renderManaged(dest, readFileSync(path.join(root, dest)), gov), lock, nextLock, { force: true, actions });
    }
  }
  const agentsFile = path.join(root, "AGENTS.md");
  const before = existsSync(agentsFile) ? readFileSync(agentsFile, "utf8") : "";
  const after = upsertRegion(before, agentsBlock());
  if (after !== before) {
    writeFileSync(agentsFile, after);
    actions.push({ kind: before ? "updated" : "created", path: "AGENTS.md (agd block)" });
  }
  if (own) writeJson(path.join(root, PATHS.lock), nextLock);
  return actions;
}

const GUARD_PLUGIN = ".opencode/plugins/agd-guard.js";
const OPENCODE_CONFIG = ".opencode/opencode.jsonc";

/**
 * `agd doctor` checks of a governed project, as [{ status, name, message }]:
 * - the guard plugin is the managed copy (the hash `agd upgrade` recorded in the lock, and this agd's own
 *   copy when running from the harness clone): a different file enforces something else;
 * - `.opencode/opencode.jsonc` is what governance generates (default agent, native deny rules). OpenCode
 *   loads every plugin in `.opencode/plugins/` by itself, so the config does not list the guard;
 * - with BMAD installed, `uv` is on PATH (`hasUv`): BMAD skills run their scripts with it.
 * Missing files are reported by the caller's existence checks.
 */
export function doctorProject(root, { hasUv = () => true } = {}) {
  const checks = [];
  const add = (status, name, message) => checks.push({ status, name, message });
  const lock = readLock(root);
  const gov = loadGovernance(root);
  const h = harnessRoot();

  const guard = path.join(root, GUARD_PLUGIN);
  if (existsSync(guard)) {
    const current = fileSha256(guard);
    const recorded = lock.files?.[GUARD_PLUGIN];
    const shipped = h ? contentSha256(renderManaged(GUARD_PLUGIN, readFileSync(path.join(h, "harness/opencode/plugins/agd-guard.js")), gov)) : null;
    if (recorded && current !== recorded) add("warn", "guard-plugin", `${GUARD_PLUGIN} differs from the managed copy (edited locally): the guard may not enforce the policy. Restore it with: agd upgrade --force`);
    else if (shipped && current !== shipped) add("warn", "guard-plugin", `${GUARD_PLUGIN} is not this agd's copy (older or newer version). Refresh it with: agd upgrade`);
    else if (!recorded && !shipped) add("warn", "guard-plugin", `${GUARD_PLUGIN} cannot be checked: ${PATHS.lock} has no hash for it. Run: agd upgrade`);
    else add("pass", "guard-plugin", `${GUARD_PLUGIN} matches the managed copy`);
  }

  const config = path.join(root, OPENCODE_CONFIG);
  if (existsSync(config)) {
    const current = readFileSync(config, "utf8").replace(/\r\n/g, "\n");
    if (current !== renderOpencodeConfig(root, gov)) add("warn", "opencode-config", `${OPENCODE_CONFIG} is not what ${PATHS.governance} generates (edited by hand, or governance changed since). Regenerate it with: agd configure`);
    else add("pass", "opencode-config", `${OPENCODE_CONFIG} is generated from governance; OpenCode loads the guard from .opencode/plugins/ by itself`);
  }

  if (bmadStatus(root).installed) {
    if (hasUv()) add("pass", "uv", "uv is on PATH (BMAD skills run their scripts with it)");
    else add("warn", "uv", "uv is not on PATH: BMAD skills run their Python scripts with it (they resolve their configuration first), so BMAD workflows (PRD, UX, architecture, stories) fail when they start. Install uv (https://docs.astral.sh/uv/) and open a new terminal");
  }
  return checks;
}

function seed(root, rel, content, actions) {
  const file = path.join(root, rel);
  if (existsSync(file)) return;
  ensureDir(path.dirname(file));
  writeFileSync(file, content);
  actions.push({ kind: "seeded", path: rel });
}

const GITIGNORE = [
  ["# agd local state (routing audit, active change)", `${PATHS.local}/`],
  ["# BMAD working output: frozen into change requests with `agd bmad import`, never normative", `${BMAD_DEFAULTS.output_folder}/`],
];

function ensureGitignore(root, actions) {
  const file = path.join(root, ".gitignore");
  let text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const lines = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  let changed = false;
  for (const [comment, entry] of GITIGNORE) {
    if (lines.has(entry)) continue;
    text = `${text.trimEnd() ? `${text.trimEnd()}\n\n` : ""}${comment}\n${entry}\n`;
    changed = true;
  }
  if (!changed) return;
  writeFileSync(file, text);
  actions.push({ kind: "updated", path: ".gitignore" });
}

// With BMAD, requirements/NFRs live in the PRD and the architecture in the BMAD spine (docs/design/):
// seeding hand-written equivalents would create two sources of truth.
const BMAD_REPLACES = ["docs/product/requirements.md", "docs/product/non-functional.md", "docs/architecture/architecture.md"];

export function initProject(target, { name, owners = [], force = false, bmad = BMAD_DEFAULTS.enabled, inHarness = false } = {}) {
  const h = requireHarness();
  const root = path.resolve(target);
  const rel = path.relative(path.resolve(h), root);
  if (!inHarness && (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)))) {
    throw new AgdError(
      `${root} is the agd harness clone (or inside it). Govern your project in its own folder and repository instead: ` +
        `"agd init ../my-project". The harness's docs/ are agd's manuals: governed as a baseline, every agd update would ` +
        `look like a baseline change. To do it anyway, pass --in-harness.`,
      { code: "INIT_IN_HARNESS" },
    );
  }
  ensureDir(root);
  const actions = [];
  if (!existsSync(path.join(root, PATHS.governance))) {
    const gov = {
      ...structuredClone(DEFAULT_GOVERNANCE),
      project: name ?? path.basename(root),
      owners: owners.length ? owners : DEFAULT_GOVERNANCE.owners,
      bmad: { ...structuredClone(BMAD_DEFAULTS), enabled: bmad },
    };
    writeJson(path.join(root, PATHS.governance), gov);
    actions.push({ kind: "seeded", path: PATHS.governance });
  }
  const templateDir = path.join(h, "template");
  const bmadOn = loadGovernance(root).bmad?.enabled !== false;
  for (const rel of walk(templateDir)) {
    const file = path.join(root, rel);
    if (existsSync(file)) continue;
    if (bmadOn ? BMAD_REPLACES.includes(rel) : rel.startsWith("docs/design/")) continue;
    ensureDir(path.dirname(file));
    cpSync(path.join(templateDir, rel), file);
    actions.push({ kind: "seeded", path: rel });
  }
  const gov = loadGovernance(root);
  seed(root, ".github/CODEOWNERS", codeowners(gov), actions);
  seed(root, "CLAUDE.md", "# Claude Code instructions\n\n@AGENTS.md\n@.engineering/policy/engineering-policy.md\n", actions);
  ensureGitignore(root, actions);
  return upgradeProject(root, { force, actions, init: true });
}

export function upgradeProject(target, { force = false, actions = [], init = false } = {}) {
  const h = requireHarness();
  const root = path.resolve(target);
  if (!existsSync(path.join(root, PATHS.governance))) throw new AgdError(`${root} is not a governed project (run "agd init" first)`);
  const lock = readLock(root);
  const nextLock = { agd_version: AGD_VERSION, stack_version: parseJsonc(readFileSync(path.join(h, "stack.lock.json"), "utf8")).stack_version, files: {} };
  const shipped = new Set();
  const gov = loadGovernance(root);
  for (const { src, dest } of managedFiles(h)) {
    shipped.add(dest);
    placeManaged(root, dest, renderManaged(dest, readFileSync(src), gov), lock, nextLock, { force, actions });
  }
  shipped.add(".opencode/opencode.jsonc");
  shipped.add(".claude/settings.json");
  configureProject(root, { force, lock, nextLock, actions });
  ensureGitignore(root, actions);
  if (bmadStatus(root).installed && gov.bmad?.enabled !== false) {
    for (const f of writeBmadOverrides(root, gov)) actions.push({ kind: "updated", path: f });
  }
  // Retire files a previous version shipped and this one no longer does (only if unmodified).
  for (const [dest, hash] of Object.entries(lock.files ?? {})) {
    if (shipped.has(dest)) continue;
    const file = path.join(root, dest);
    if (existsSync(file) && fileSha256(file) === hash) {
      rmSync(file);
      actions.push({ kind: "removed", path: dest });
    }
  }
  // The pre-agd baseline, once: from Git history before the adoption commit (at init, all of it). Never replaced here.
  try {
    const baseline = writeBaselineMetrics(root);
    if (baseline.written) actions.push({ kind: "seeded", path: baseline.file });
  } catch {
    // a measurement must never break an install; agd metrics --baseline records it later
  }
  writeJson(path.join(root, PATHS.lock), nextLock);
  return { root, actions, init };
}
