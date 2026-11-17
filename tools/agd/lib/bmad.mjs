// BMAD Method is the design engine of the governed workflow.
//
// BMAD 6.12 installs skills (OpenCode reads .agents/skills; Gentle AI's skill registry indexes them).
// - Its planning folder is the baseline itself: docs/design/ (PRD, UX, architecture, brief, epics and
//   stories). Design agents running BMAD edit it; implementation agents cannot (governance).
// - Each document has one fixed location (no dated run folders), so versions never pile up: Git and
//   the change requests are the history.
// - Its implementation-phase skills (dev agent, build loops, sprint planning, code review…) would
//   compete with Gentle AI's ODD execution, so agd removes them.
// Durable settings live in BMAD's own team overrides (_bmad/custom/*.toml), which its installer never touches.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { findChange } from "./changes.mjs";
import { userName } from "./git.mjs";
import { AgdError, ensureDir, fileSha256, nowIso, spawnPortable, toPosix, writeJson } from "./util.mjs";

const IS_WIN = process.platform === "win32";

export const BMAD_DEFAULTS = {
  enabled: true,
  modules: ["bmm"],
  tools: ["opencode"],
  output_folder: "_bmad-output",
  // BMAD's planning_artifacts: the normative design documents.
  design_folder: "docs/design",
  communication_language: "Spanish",
  document_output_language: "English",
  // Implementation-phase or overlapping skills removed after every install/update.
  excluded_skills: [
    "bmad-agent-dev",
    "bmad-build",
    "bmad-build-auto",
    "bmad-code-review",
    "bmad-correct-course",
    "bmad-sprint-planning",
    "bmad-qa-generate-e2e-tests",
    "bmad-retrospective",
    "bmad-walkthrough",
    "bmad-spec",
    "bmad-project-context",
  ],
};

const SKILL_DIRS = [".agents/skills", ".claude/skills", ".opencode/skills"];
const COMMAND_DIRS = [".opencode/commands", ".claude/commands"];

export function bmadConfig(gov) {
  return { ...BMAD_DEFAULTS, ...(gov.bmad ?? {}) };
}

export function bmadStatus(root) {
  const manifest = path.join(root, "_bmad", "_config", "manifest.yaml");
  if (!existsSync(manifest)) return { installed: false, version: null, skills: [] };
  const m = /installation:\s*\n\s*version:\s*["']?([\d.]+)/.exec(readFileSync(manifest, "utf8"));
  const skills = [];
  for (const dir of SKILL_DIRS) {
    const full = path.join(root, dir);
    if (!existsSync(full)) continue;
    for (const e of readdirSync(full)) if (e.startsWith("bmad-")) skills.push(`${dir}/${e}`);
  }
  return { installed: true, version: m?.[1] ?? null, skills: skills.sort() };
}

/** Remove excluded skills and their commands. Returns the removed repository-relative paths. */
export function pruneBmad(root, gov) {
  const { excluded_skills } = bmadConfig(gov);
  const removed = [];
  for (const name of excluded_skills) {
    for (const dir of SKILL_DIRS) {
      const p = path.join(root, dir, name);
      if (existsSync(p)) {
        rmSync(p, { recursive: true, force: true });
        removed.push(`${dir}/${name}`);
      }
    }
    for (const dir of COMMAND_DIRS) {
      const p = path.join(root, dir, `${name}.md`);
      if (existsSync(p)) {
        rmSync(p, { force: true });
        removed.push(`${dir}/${name}.md`);
      }
    }
  }
  return removed;
}

export function bmadInstallArgs(root, gov, { version, action }) {
  const cfg = bmadConfig(gov);
  const args = [
    "-y",
    `bmad-method@${version}`,
    "install",
    "--directory",
    root,
    "--modules",
    cfg.modules.join(","),
    "--tools",
    cfg.tools.join(","),
    "--yes",
    "--no-shims",
    "--output-folder",
    cfg.output_folder,
    "--communication-language",
    cfg.communication_language,
    "--document-output-language",
    cfg.document_output_language,
    "--user-name",
    userName(root) || "engineer",
  ];
  if (action) args.push("--action", action);
  return args;
}

const AGD_TOML_BEGIN = "# agd:begin — managed by agd (`agd bmad install` / `agd upgrade`); edits inside are overwritten";
const AGD_TOML_END = "# agd:end";

/** One fixed folder per document type, so updates edit the same file instead of creating dated copies. */
const WORKFLOW_OUTPUTS = {
  "bmad-product-brief": ["brief_output_path", "brief"],
  "bmad-prd": ["prd_output_path", "prd"],
  "bmad-ux": ["ux_output_path", "ux"],
  "bmad-architecture": ["spine_output_path", "architecture"],
};

const BASELINE_FACTS = (cfg) => [
  "file:{project-root}/.engineering/policy/engineering-policy.md",
  `The documents in ${cfg.design_folder}/ are the approved engineering baseline. Update them in place; never create a dated copy.`,
  "Every change to the baseline belongs to a change request (changes/proposed/CR-XXXX-*/change.md); a human accepts it with `agd change approve`.",
  "Keep FR-N, NFR-N, BR-N and UJ-N identifiers stable: never renumber or reuse them. To change an item's meaning, mark it `Status: superseded` with `Superseded-by:` and add a new one.",
  // Where agd looks for each BMAD document (harness/policy/documentation.json).
  `Fixed output locations (agd expects each document exactly there): product brief in ${cfg.design_folder}/brief/, PRD in ${cfg.design_folder}/prd/prd.md, UX in ${cfg.design_folder}/ux/, architecture spine in ${cfg.design_folder}/architecture/, epics and stories in ${cfg.design_folder}/epics.md. Business rules are not a BMAD document: write them in docs/product/business-rules.md.`,
  "agd registers these identifiers: FR-N (requirement), BR-N (business rule), NFR-N (non-functional requirement), CT-N (contract), UJ-N (user journey), AD-N (architecture spine decision) and ADR-NNNN (decision record, one file each). Write the number without padding (FR-1, not FR-001), in a heading (`## FR-1: ...`) or a bold bullet (`- **FR-1**: ...`).",
  "Stories keep BMAD's `Story N.M` numbering and are not registered identifiers; every story cites the FR identifiers it implements (for example `Covers: FR-1, FR-3`).",
  "Every workflow ends inside agd: run `node .engineering/agd/agd.mjs verify`, fix what it reports, then ask the user to type `!agd change digest CR-XXXX` and, if they accept it, `!agd change approve CR-XXXX` in OpenCode's shell mode. Stop there.",
  "Never end by declaring the work \"ready for development\", and never route through bmad-help to implementation skills: implementation starts only from an approved change request (`agd plan CR-XXXX`), outside BMAD.",
];

function toml(value) {
  return Array.isArray(value) ? `[\n${value.map((v) => `  ${JSON.stringify(v)},`).join("\n")}\n]` : JSON.stringify(value);
}

/** The managed part of _bmad/custom/config.toml (central overrides). */
export function centralOverrides(cfg) {
  return [
    AGD_TOML_BEGIN,
    "[core]",
    `communication_language = ${toml(cfg.communication_language)}`,
    `document_output_language = ${toml(cfg.document_output_language)}`,
    `output_folder = ${toml(cfg.output_folder)}`,
    "",
    "[modules.bmm]",
    `planning_artifacts = ${toml(`{project-root}/${cfg.design_folder}`)}`,
    `implementation_artifacts = ${toml(`{project-root}/${cfg.output_folder}/implementation-artifacts`)}`,
    `project_knowledge = ${toml(`${cfg.output_folder}/project-knowledge`)}`,
    AGD_TOML_END,
  ].join("\n");
}

export function workflowOverrides(cfg, skill) {
  const lines = [AGD_TOML_BEGIN, "[workflow]"];
  const out = WORKFLOW_OUTPUTS[skill];
  if (out) lines.push(`${out[0]} = "{planning_artifacts}"`, `run_folder_pattern = ${toml(out[1])}`);
  lines.push(`persistent_facts = ${toml(BASELINE_FACTS(cfg))}`, AGD_TOML_END);
  return lines.join("\n");
}

function upsertTomlRegion(file, block) {
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const start = text.indexOf("# agd:begin");
  const end = text.indexOf(AGD_TOML_END);
  const next = start !== -1 && end > start ? text.slice(0, start) + block + text.slice(end + AGD_TOML_END.length) : `${block}\n\n${text}`.trimEnd() + "\n";
  if (next !== text) {
    ensureDir(path.dirname(file));
    writeFileSync(file, next);
    return true;
  }
  return false;
}

/** Write agd's settings into BMAD's team override files. Returns the files that changed. */
export function writeBmadOverrides(root, gov) {
  const cfg = bmadConfig(gov);
  const dir = path.join(root, "_bmad", "custom");
  const changed = [];
  if (upsertTomlRegion(path.join(dir, "config.toml"), centralOverrides(cfg))) changed.push("_bmad/custom/config.toml");
  for (const skill of [...Object.keys(WORKFLOW_OUTPUTS), "bmad-create-epics-and-stories"]) {
    if (cfg.excluded_skills.includes(skill)) continue;
    if (upsertTomlRegion(path.join(dir, `${skill}.toml`), workflowOverrides(cfg, skill))) changed.push(`_bmad/custom/${skill}.toml`);
  }
  ensureDir(path.join(root, cfg.design_folder));
  return changed;
}

/** Install or update BMAD to the pinned version, then prune. */
export function installBmad(root, gov, { version, force = false, dryRun = false, log = () => {} }) {
  if (!version) throw new AgdError("No pinned bmad-method version (stack.lock.json)");
  const before = bmadStatus(root);
  if (before.installed && before.version === version && !force) {
    if (dryRun) return { action: "ok", version, removed: [] };
    const overrides = writeBmadOverrides(root, gov);
    return { action: "ok", version, removed: pruneBmad(root, gov), overrides };
  }
  const action = before.installed ? "update" : null;
  const args = bmadInstallArgs(root, gov, { version, action });
  log(`  npx ${args.join(" ")}`);
  if (dryRun) return { action: action ?? "install", version, removed: [] };
  writeBmadOverrides(root, gov); // before installing: BMAD never touches _bmad/custom/
  const r = spawnPortable("npx", args, { cwd: root, stdio: "inherit", timeout: 900000 });
  if (r.status !== 0) throw new AgdError(`bmad-method ${version} install failed (exit ${r.status ?? r.error?.message})`);
  const removed = pruneBmad(root, gov);
  const overrides = writeBmadOverrides(root, gov);
  const after = bmadStatus(root);
  if (after.version !== version) throw new AgdError(`BMAD reports version ${after.version ?? "unknown"} after installing ${version}`);
  return { action: action ?? "install", version, removed, overrides, skills: after.skills };
}

function walk(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir)) {
    const full = path.join(dir, e);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out.sort();
}

/** Freeze working artifacts (e.g. research in _bmad-output/) into a proposed change request as non-normative evidence. */
export function importBmad(root, gov, id, { from } = {}) {
  const cfg = bmadConfig(gov);
  const cr = findChange(root, gov, id);
  if (cr.state !== "proposed") throw new AgdError(`${id} is ${cr.state}; import BMAD artifacts while it is proposed`);
  const source = path.resolve(root, from ?? cfg.output_folder);
  const files = walk(source).filter((f) => !path.basename(f).startsWith("."));
  if (!files.length) throw new AgdError(`No BMAD artifacts found in ${toPosix(path.relative(root, source)) || source}`);
  const dest = path.join(cr.dir, "inputs", "bmad");
  ensureDir(dest);
  const entries = [];
  for (const f of files) {
    const rel = toPosix(path.relative(source, f));
    const target = path.join(dest, rel);
    ensureDir(path.dirname(target));
    cpSync(f, target);
    entries.push({ path: rel, sha256: fileSha256(target) });
  }
  writeJson(path.join(dest, "manifest.json"), {
    note: "Frozen BMAD artifacts used as evidence for this change request. Not normative: the baseline is whatever drafts/ promote.",
    imported_at: nowIso(),
    bmad_version: bmadStatus(root).version,
    source: toPosix(path.relative(root, source)),
    files: entries,
  });
  return { cr, dest: toPosix(path.relative(root, dest)), files: entries.map((e) => e.path) };
}
