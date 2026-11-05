// BMAD Method as the discovery/design front-end of the governed workflow.
//
// BMAD 6.12 installs skills (OpenCode reads .agents/skills; Gentle AI's skill registry indexes them).
// Its implementation-phase skills (dev agent, build loops, sprint planning, stories, code review…)
// would compete with Gentle AI's ODD execution, so agd keeps only discovery and design skills.
// BMAD writes to its own output folder (git-ignored, non-normative); `agd bmad import` freezes the
// artifacts into a change request as evidence, and the architect turns them into baseline drafts.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { findChange } from "./changes.mjs";
import { userName } from "./git.mjs";
import { AgdError, ensureDir, fileSha256, nowIso, toPosix, writeJson } from "./util.mjs";

const IS_WIN = process.platform === "win32";

export const BMAD_DEFAULTS = {
  enabled: true,
  modules: ["bmm"],
  tools: ["opencode"],
  output_folder: "_bmad-output",
  communication_language: "Spanish",
  document_output_language: "English",
  // Implementation-phase or overlapping skills removed after every install/update.
  excluded_skills: [
    "bmad-agent-dev",
    "bmad-build",
    "bmad-build-auto",
    "bmad-code-review",
    "bmad-correct-course",
    "bmad-create-epics-and-stories",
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
    // Keep BMAD's "project knowledge" out of docs/, which is the normative baseline.
    "--set",
    `bmm.project_knowledge=${cfg.output_folder}/project-knowledge`,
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

/** Install or update BMAD to the pinned version, then prune. */
export function installBmad(root, gov, { version, force = false, dryRun = false, log = () => {} }) {
  if (!version) throw new AgdError("No pinned bmad-method version (stack.lock.json)");
  const before = bmadStatus(root);
  if (before.installed && before.version === version && !force) {
    const removed = dryRun ? [] : pruneBmad(root, gov);
    return { action: "ok", version, removed };
  }
  const action = before.installed ? "update" : null;
  const args = bmadInstallArgs(root, gov, { version, action });
  log(`  npx ${args.join(" ")}`);
  if (dryRun) return { action: action ?? "install", version, removed: [] };
  const r = spawnSync("npx", args, { cwd: root, stdio: "inherit", shell: IS_WIN, timeout: 900000 });
  if (r.status !== 0) throw new AgdError(`bmad-method ${version} install failed (exit ${r.status ?? r.error?.message})`);
  const removed = pruneBmad(root, gov);
  const after = bmadStatus(root);
  if (after.version !== version) throw new AgdError(`BMAD reports version ${after.version ?? "unknown"} after installing ${version}`);
  return { action: action ?? "install", version, removed, skills: after.skills };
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

/** Freeze BMAD artifacts into a proposed change request as non-normative evidence. */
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
