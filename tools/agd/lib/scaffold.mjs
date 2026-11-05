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
import { BMAD_DEFAULTS } from "./bmad.mjs";
import { DEFAULT_GOVERNANCE, PATHS, loadGovernance } from "./config.mjs";
import { AGD_VERSION, AgdError, ensureDir, fileSha256, parseJsonc, readJsonc, sha256, toPosix, writeJson } from "./util.mjs";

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
  list.push({ src: path.join(h, "harness/opencode/plugins/agd-guard.js"), dest: ".opencode/plugins/agd-guard.js" });
  for (const f of walk(path.join(h, "harness/opencode/agents"))) list.push({ src: path.join(h, "harness/opencode/agents", f), dest: `.opencode/agents/${f}` });
  for (const f of walk(path.join(h, "harness/skills"))) list.push({ src: path.join(h, "harness/skills", f), dest: `.opencode/skills/${f}` });
  list.push({ src: path.join(h, "harness/github/workflows/engineering-gates.yml"), dest: ".github/workflows/engineering-gates.yml" });
  return list;
}

const AGENTS_BEGIN = "<!-- agd:begin — managed by agd, edits inside this block are overwritten -->";
const AGENTS_END = "<!-- agd:end -->";

export function agentsBlock() {
  return `${AGENTS_BEGIN}
## Architecture-governed development

This repository is governed by an approved engineering baseline. Before any work, follow
\`.engineering/policy/engineering-policy.md\`.

- **Normative (source of truth):** \`docs/product/\` (FR, BR, NFR), \`docs/architecture/\` (architecture,
  components, ADRs), \`docs/contracts/\` (CT), versioned in \`.engineering/baseline.json\`.
- **Not normative:** \`odd/\`, \`.atl/\`, \`_bmad-output/\`, \`changes/proposed/\`, \`changes/archived/\`, Engram memories.
- **BMAD** skills are for discovery/design only; freeze their output into a CR with \`agd bmad import <CR>\`.
- **Before changing behavior:** skill \`engineering-preflight\`, or
  \`node .engineering/agd/agd.mjs preflight "<request>"\`, then \`agd context <IDs>\`.
- **Features / structural changes:** skill \`engineering-change\` → change request → stop for human approval.
- Never edit normative or human-only paths directly; never approve anything yourself.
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
  let config = {
    $schema: "https://opencode.ai/config.json",
    instructions: [PATHS.policy],
    permissions: deny,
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
  for (const g of [...gov.human_only_paths, ...gov.normative_paths]) deny.push(`Edit(${g})`, `Write(${g})`);
  for (const sub of ["approve", "reject", "promote", "close", "start", "stop"]) deny.push(`Bash(node .engineering/agd/agd.mjs change ${sub}:*)`);
  return JSON.stringify({ $comment: "GENERATED by agd configure: governance for Claude Code sessions (same rules as OpenCode).", permissions: { deny } }, null, 2) + "\n";
}

function codeowners(gov) {
  const owners = (gov.owners ?? []).join(" ") || "@your-github-user";
  return [
    "# Reviewers who must approve changes to the engineering baseline and its controls.",
    "# Enable branch protection with 'Require review from Code Owners' for this to be binding.",
    `/docs/product/ ${owners}`,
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
    if (current === sha256(content)) {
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
  nextLock.files[dest] = sha256(content);
  actions.push({ kind: existed ? "updated" : "created", path: dest });
}

export function configureProject(root, { force = false, lock, nextLock, actions = [] } = {}) {
  const gov = loadGovernance(root);
  const own = !lock;
  lock ??= readLock(root);
  nextLock ??= { ...lock, files: { ...lock.files } };
  placeManaged(root, ".opencode/opencode.jsonc", renderOpencodeConfig(root, gov), lock, nextLock, { force, actions });
  placeManaged(root, ".claude/settings.json", renderClaudeSettings(gov), lock, nextLock, { force, actions });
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

export function initProject(target, { name, owners = [], force = false } = {}) {
  const h = requireHarness();
  const root = path.resolve(target);
  ensureDir(root);
  const actions = [];
  if (!existsSync(path.join(root, PATHS.governance))) {
    const gov = {
      ...structuredClone(DEFAULT_GOVERNANCE),
      project: name ?? path.basename(root),
      owners: owners.length ? owners : DEFAULT_GOVERNANCE.owners,
      bmad: structuredClone(BMAD_DEFAULTS),
    };
    writeJson(path.join(root, PATHS.governance), gov);
    actions.push({ kind: "seeded", path: PATHS.governance });
  }
  const templateDir = path.join(h, "template");
  for (const rel of walk(templateDir)) {
    const file = path.join(root, rel);
    if (existsSync(file)) continue;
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
  for (const { src, dest } of managedFiles(h)) {
    shipped.add(dest);
    placeManaged(root, dest, readFileSync(src), lock, nextLock, { force, actions });
  }
  shipped.add(".opencode/opencode.jsonc");
  shipped.add(".claude/settings.json");
  configureProject(root, { force, lock, nextLock, actions });
  ensureGitignore(root, actions);
  // Retire files a previous version shipped and this one no longer does (only if unmodified).
  for (const [dest, hash] of Object.entries(lock.files ?? {})) {
    if (shipped.has(dest)) continue;
    const file = path.join(root, dest);
    if (existsSync(file) && fileSha256(file) === hash) {
      rmSync(file);
      actions.push({ kind: "removed", path: dest });
    }
  }
  writeJson(path.join(root, PATHS.lock), nextLock);
  return { root, actions, init };
}
