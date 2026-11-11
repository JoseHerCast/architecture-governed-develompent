// Change requests (CRs): the only path by which the normative baseline evolves.
//
// changes/
//   proposed/CR-0007-slug/change.md        <- agents may write here
//   proposed/CR-0007-slug/drafts/<path>    <- proposed new content of normative files
//   proposed/CR-0007-slug/drafts.lock.json <- hash of each target when it was drafted
//   approved/...                           <- human-only (moved by `agd change approve`)
//   archived/...                           <- implemented / rejected / withdrawn
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CHANGE_STATES, PATHS, loadBaseline, loadGovernance } from "./config.mjs";
import { buildIndex } from "./docs.mjs";
import { assessDocumentation } from "./docsplan.mjs";
import { parseFrontmatter, renderFrontmatter, setFrontmatterFields } from "./frontmatter.mjs";
import { literalPrefix, matchAny } from "./glob.mjs";
import { git } from "./git.mjs";
import { AgdError, bumpSemver, ensureDir, fileSha256, nowIso, readJsonc, slugify, today, toPosix, writeJson } from "./util.mjs";

export const CHANGE_TYPES = ["patch", "feature", "structural"];
const CR_DIR = /^(CR-\d{4})(?:-.*)?$/;

function changesRoot(root, gov) {
  return path.join(root, gov.changes_dir ?? "changes");
}

function listFilesRel(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d)) {
      const full = path.join(d, e);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(toPosix(path.relative(dir, full)));
    }
  };
  walk(dir);
  return out.sort();
}

export function readChange(dir, state, root) {
  const file = path.join(dir, "change.md");
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  const { data } = parseFrontmatter(text, toPosix(path.relative(root, file)));
  const lockFile = path.join(dir, "drafts.lock.json");
  const drafts = listFilesRel(path.join(dir, "drafts"));
  return {
    id: data?.id ?? CR_DIR.exec(path.basename(dir))?.[1],
    state,
    dir,
    relDir: toPosix(path.relative(root, dir)),
    file,
    meta: data ?? {},
    drafts,
    lock: existsSync(lockFile) ? readJsonc(lockFile) : {},
  };
}

export function listChanges(root, gov) {
  const base = changesRoot(root, gov);
  const out = [];
  for (const state of Object.keys(CHANGE_STATES)) {
    const dir = path.join(base, state);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir).sort()) {
      if (!CR_DIR.test(entry)) continue;
      const full = path.join(dir, entry);
      if (!statSync(full).isDirectory()) continue;
      const cr = readChange(full, state, root);
      if (cr) out.push(cr);
    }
  }
  return out;
}

export function findChange(root, gov, id) {
  const cr = listChanges(root, gov).find((c) => c.id === id);
  if (!cr) throw new AgdError(`Change request ${id} not found under ${gov.changes_dir}/`, { code: "CR_NOT_FOUND" });
  return cr;
}

export function nextChangeId(root, gov) {
  const max = listChanges(root, gov).reduce((m, c) => Math.max(m, Number(c.id?.slice(3)) || 0), 0);
  return `CR-${String(max + 1).padStart(4, "0")}`;
}

const CHANGE_BODY = `
## 1. Request
<!-- What was asked, by whom, and why now. Quote the original request. -->

## 2. Preflight: affected baseline
<!-- Output of the engineering-preflight skill. List every affected ID with its current status. -->
| ID | Kind | Current status | Impact |
|----|------|----------------|--------|

## 3. Conflicts with the accepted baseline
<!-- Business rules, ADRs or contracts this request contradicts. "None" only after checking. -->

## 4. Proposal
<!-- The change to requirements / rules / architecture / contracts. Normative text goes in drafts/. -->

## 5. Alternatives considered

## 6. Acceptance criteria
<!-- Testable statements. Each maps to at least one test in the verification plan. -->

## 7. Verification plan
<!-- Tests, checks and evidence that must exist before the change can be closed. -->

## 8. Implementation notes for ODD
<!-- Scope, files/components, sequencing. Gentle AI executes from here; it does not redefine scope. -->

## 9. Decision
<!-- Filled by the human approver (agd change approve). -->
`;

export function createChange(root, gov, { title, type = "feature", affects = [], introduces = [], scope = [], risk = "medium", author = "agent" }) {
  if (!title) throw new AgdError("A change request needs a title");
  if (!CHANGE_TYPES.includes(type)) throw new AgdError(`Unknown change type "${type}" (use ${CHANGE_TYPES.join(", ")})`);
  const id = nextChangeId(root, gov);
  const baseline = loadBaseline(root);
  const dir = path.join(changesRoot(root, gov), "proposed", `${id}-${slugify(title)}`);
  ensureDir(path.join(dir, "drafts"));
  const front = renderFrontmatter({
    id,
    title,
    type,
    status: "proposed",
    baseline: baseline.version,
    created: today(),
    author,
    risk,
    affects,
    introduces,
    scope,
    approved_by: null,
    approved_at: null,
  });
  writeFileSync(path.join(dir, "change.md"), `${front}\n# ${id}: ${title}\n${CHANGE_BODY}`);
  writeFileSync(path.join(dir, "drafts", ".gitkeep"), "");
  writeJson(path.join(dir, "drafts.lock.json"), {});
  return readChange(dir, "proposed", root);
}

/** Copy a normative file into the CR's drafts/ tree (or start a new one) so it can be edited safely. */
export function draftFile(root, gov, id, target) {
  const cr = findChange(root, gov, id);
  if (cr.state !== "proposed") throw new AgdError(`${id} is ${cr.state}; drafts can only change while proposed`);
  const rel = toPosix(path.normalize(target)).replace(/^\.\//, "");
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new AgdError(`Draft target must be inside the repository: ${target}`);
  if (!matchAny(rel, gov.normative_paths)) {
    throw new AgdError(`${rel} is not a normative path (${gov.normative_paths.join(", ")}). Implementation changes do not need drafts.`);
  }
  const src = path.join(root, rel);
  const dest = path.join(cr.dir, "drafts", rel);
  ensureDir(path.dirname(dest));
  if (!existsSync(dest)) {
    if (existsSync(src)) cpSync(src, dest);
    else writeFileSync(dest, "");
  }
  const lockFile = path.join(cr.dir, "drafts.lock.json");
  const lock = existsSync(lockFile) ? readJsonc(lockFile) : {};
  if (!(rel in lock)) lock[rel] = { base_sha256: existsSync(src) ? fileSha256(src) : null };
  writeJson(lockFile, lock);
  return { cr, target: rel, draft: toPosix(path.relative(root, dest)) };
}

/** Next ADR number across the accepted decisions and every change request's drafts. */
export function nextAdrId(root, gov) {
  const dir = gov.normative.decisions_dir;
  const seen = [];
  const scan = (d) => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d)) {
      const m = /^ADR-(\d{4})/.exec(e);
      if (m) seen.push(Number(m[1]));
    }
  };
  scan(path.join(root, dir));
  for (const cr of listChanges(root, gov)) scan(path.join(cr.dir, "drafts", dir));
  return `ADR-${String(Math.max(0, ...seen) + 1).padStart(4, "0")}`;
}

export function draftAdr(root, gov, id, { title, supersedes = [] }) {
  if (!title) throw new AgdError("An ADR needs a title");
  const cr = findChange(root, gov, id);
  if (cr.state !== "proposed") throw new AgdError(`${id} is ${cr.state}; drafts can only change while proposed`);
  const adrId = nextAdrId(root, gov);
  const target = `${gov.normative.decisions_dir}/${adrId}-${slugify(title)}.md`;
  const dest = path.join(cr.dir, "drafts", target);
  ensureDir(path.dirname(dest));
  const front = renderFrontmatter({ id: adrId, title, status: "accepted", date: today(), change: id, supersedes, superseded_by: null });
  writeFileSync(
    dest,
    `${front}\n# ${adrId}: ${title}\n\n## Context\n<!-- Forces, constraints and the baseline items (FR/BR/NFR) that make this decision necessary. -->\n\n` +
      `## Options considered\n1. …\n2. …\n\n## Decision\n<!-- What we decided and why, in one paragraph. -->\n\n` +
      `## Consequences\n<!-- Positive, negative, follow-ups, what becomes harder. -->\n\n## Verification\n<!-- How we will know the decision holds (tests, fitness functions, metrics). -->\n`,
  );
  const lockFile = path.join(cr.dir, "drafts.lock.json");
  const lock = existsSync(lockFile) ? readJsonc(lockFile) : {};
  lock[target] = { base_sha256: null };
  writeJson(lockFile, lock);
  return { cr, adrId, target, draft: toPosix(path.relative(root, dest)) };
}

/** Globs a change request authorizes for implementation (front matter "scope"). */
export function changeScope(meta) {
  return [meta?.scope ?? []].flat().filter(Boolean).map(String);
}

/** Feature and structural change requests state what they authorize before a human accepts them. */
function requireScope(gov, cr, action) {
  if (gov.change_control?.require_scope === false || cr.meta.type === "patch" || changeScope(cr.meta).length) return;
  throw new AgdError(
    `Cannot ${action} ${cr.id}: a ${cr.meta.type ?? "feature"} change request must list the paths it authorizes. Add e.g. scope: ["src/billing/**", "tests/billing/**"] to the front matter of ${cr.relDir}/change.md (agd change new --scope sets it).`,
    { code: "CR_SCOPE_MISSING" },
  );
}

function move(cr, root, gov, state, fields) {
  const dest = path.join(changesRoot(root, gov), state, path.basename(cr.dir));
  if (existsSync(dest)) throw new AgdError(`Destination already exists: ${toPosix(path.relative(root, dest))}`);
  const text = setFrontmatterFields(readFileSync(cr.file, "utf8"), fields);
  writeFileSync(cr.file, text);
  mkdirSync(path.dirname(dest), { recursive: true });
  renameSync(cr.dir, dest);
  return readChange(dest, state, root);
}

/** Normative files changed on this branch (committed vs the default branch, plus uncommitted). Best effort. */
/** Fingerprint of every file in the accepted baseline (history folded in order; deleted files drop out). */
export function acceptedFingerprints(baseline) {
  const files = {};
  for (const entry of baseline?.history ?? []) {
    for (const [file, sha] of Object.entries(entry.sha256 ?? {})) {
      if (sha) files[file] = sha;
      else delete files[file];
    }
  }
  return files;
}

export function changedNormativeFiles(root, gov) {
  const files = new Set();
  // Against the accepted fingerprints first: catches edits and deletions even when the baseline is not
  // committed (Git cannot report the deletion of a file it never tracked) or there is no Git at all.
  for (const [file, sha] of Object.entries(acceptedFingerprints(loadBaseline(root)))) {
    const abs = path.join(root, file);
    if (!existsSync(abs) || fileSha256(abs) !== sha) files.add(file);
  }
  const prefixes = (gov.normative_paths ?? []).map((g) => literalPrefix(g).replace(/\/$/, "")).filter(Boolean);
  const status = git(root, ["status", "--porcelain", "--untracked-files=all", "--", ...prefixes], { allowFail: true }) ?? "";
  for (const line of status.split("\n").filter(Boolean)) files.add(line.slice(3).split(" -> ").pop());
  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true });
  for (const base of ["origin/main", "origin/master", "main", "master"]) {
    if (base.endsWith(branch ?? "\0")) continue;
    const mb = git(root, ["merge-base", base, "HEAD"], { allowFail: true });
    if (!mb) continue;
    const diff = git(root, ["diff", "--name-only", mb, "HEAD", "--", ...prefixes], { allowFail: true }) ?? "";
    for (const f of diff.split("\n").filter(Boolean)) files.add(f);
    break;
  }
  return [...files].filter((f) => matchAny(f, gov.normative_paths)).sort();
}

/** Content fingerprint of each accepted file (null when the change deletes it). */
function hashes(root, files) {
  return Object.fromEntries(files.map((f) => [f, existsSync(path.join(root, f)) ? fileSha256(path.join(root, f)) : null]));
}

const sorted = (xs) => [...xs].sort();

/**
 * Diff the docs index against the ID registry (`ids` in baseline.json) for the acceptance of `cr`, enforce
 * the integrity rules of an approval, and return { ids, entry, warnings }: the next registry and the
 * `ids` field of the new history entry. Throws (nothing written) when the approval is not sound.
 *
 * Seeding: a baseline that was never accepted has an empty registry, so its first acceptance defines every
 * ID. An accepted baseline without `ids` (written by an older agd) is seeded lazily at its next acceptance:
 * the pre-approval state is only known for the files this CR did not change, so IDs found there are known
 * to pre-exist (they still count for ID_REUSED). Only the IDs the CR lists in `introduces` are attributed to
 * it; every other ID is registered with `cr: null` (defined before the registry existed), and the
 * removed/changed checks start with the next acceptance. The history entry is marked `seeded: true`.
 */
function ledgerFor(root, gov, baseline, cr, files, version) {
  const current = new Map([...buildIndex(root, gov).items.values()].map((i) => [i.id, i]));
  const introduces = [cr.meta.introduces ?? []].flat();
  const affects = new Set([cr.meta.affects ?? []].flat());
  const seeded = !baseline.ids && baseline.status === "accepted";
  const changedFiles = new Set(files);
  const registry = seeded
    ? Object.fromEntries([...current.values()].filter((i) => !changedFiles.has(i.file)).map((i) => [i.id, { title: i.title, status: i.status, cr: null, version: baseline.version }]))
    : (baseline.ids ?? {});

  const added = seeded ? introduces.filter((id) => current.has(id) && !registry[id]) : [...current.keys()].filter((id) => !registry[id]);
  const removed = seeded ? [] : Object.keys(registry).filter((id) => !current.has(id));
  const changed = Object.keys(registry).filter((id) => current.has(id) && (current.get(id).title !== registry[id].title || current.get(id).status !== registry[id].status));

  const problems = [];
  if (!files.length && !added.length && !changed.length && !removed.length) {
    problems.push(["CR_EMPTY", `${cr.id} changes no baseline file and no ID; a change request must carry a design change`]);
  }
  for (const id of introduces.filter((x) => !current.has(x))) problems.push(["INTRODUCED_MISSING", `${id} is listed in "introduces" but is not defined in the baseline`]);
  for (const id of introduces.filter((x) => registry[x])) {
    problems.push(["ID_REUSED", `${id} is listed in "introduces" but was already defined${registry[id].cr ? ` by ${registry[id].cr}` : ""} (v${registry[id].version}); use a new ID`]);
  }
  for (const id of removed) problems.push(["ID_REMOVED", `${id} was removed from the baseline; mark it superseded or deprecated instead of deleting it`]);
  for (const id of changed.filter((x) => current.get(x).title !== registry[x].title && !affects.has(x))) {
    problems.push(["ID_CHANGED_WITHOUT_AFFECTS", `${id} changed title ("${registry[id].title}" -> "${current.get(id).title}") but ${cr.id} does not list it in "affects"`]);
  }
  if (problems.length) {
    throw new AgdError(`Cannot accept ${cr.id}:\n  - ${problems.map(([code, msg]) => `${code}: ${msg}`).join("\n  - ")}`, { code: problems[0][0] });
  }
  const warnings = added.filter((id) => !introduces.includes(id)).map((id) => ({ code: "ID_NOT_INTRODUCED", message: `${id} is new but ${cr.id} does not list it in "introduces"` }));

  const ids = {};
  for (const id of sorted(current.keys())) {
    const prev = registry[id] ?? (seeded && !added.includes(id) ? { cr: null, version: baseline.version } : { cr: cr.id, version });
    ids[id] = { title: current.get(id).title, status: current.get(id).status, cr: prev.cr, version: prev.version };
  }
  const entry = { added: sorted(added), changed: sorted(changed), removed: sorted(removed), ...(seeded ? { seeded: true } : {}) };
  return { ids, entry, warnings };
}

/** Record a new accepted baseline version for a change request. Returns { version, previous, warnings } for rollback. */
function acceptBaseline(root, gov, cr, by, files) {
  const baselineFile = path.join(root, PATHS.baseline);
  const previous = existsSync(baselineFile) ? readFileSync(baselineFile) : null;
  const baseline = loadBaseline(root);
  const level = BUMP_BY_TYPE[cr.meta.type] ?? "minor";
  const first = baseline.status !== "accepted";
  const version = first && baseline.version === "0.0.0" ? "1.0.0" : first ? baseline.version : bumpSemver(baseline.version, level);
  const ledger = ledgerFor(root, gov, baseline, cr, files, version);
  const at = nowIso();
  let documentationLevel = baseline.documentation_level ?? null;
  try {
    documentationLevel = assessDocumentation(root, loadGovernance(root)).level;
  } catch {
    // keep the previous value
  }
  writeJson(baselineFile, {
    ...baseline,
    schema_version: 1,
    version,
    status: "accepted",
    accepted_at: at,
    documentation_level: documentationLevel,
    ids: ledger.ids,
    history: [...(baseline.history ?? []), { version, change: cr.id, title: cr.meta.title, at, by, files, sha256: hashes(root, files), ids: ledger.entry }],
  });
  return { version, previous, baselineFile, warnings: ledger.warnings };
}

/**
 * Approve a change request (human-only). If design agents edited docs/ directly (no drafts), approval
 * also accepts those edits into the baseline: version bump + history. With drafts, `promote` does that.
 */
export function approveChange(root, gov, id, { by, note, validate }) {
  if (!by) throw new AgdError("Approval requires --by <name> (a human approver)");
  const cr = findChange(root, gov, id);
  if (cr.state !== "proposed") throw new AgdError(`${id} is ${cr.state}, only proposed changes can be approved`);
  requireScope(gov, cr, "approve");
  const baseline = loadBaseline(root);
  const stale = [];
  for (const [target, entry] of Object.entries(cr.lock)) {
    const current = existsSync(path.join(root, target)) ? fileSha256(path.join(root, target)) : null;
    if (current !== entry.base_sha256) stale.push(target);
  }
  if (stale.length) {
    throw new AgdError(`${id} was drafted against an older version of: ${stale.join(", ")}. Re-draft (agd change rebase ${id}) and re-review before approving.`, { code: "STALE_DRAFTS" });
  }
  const direct = cr.drafts.filter((d) => d !== ".gitkeep").length === 0;
  if (direct && validate) {
    const problems = validate();
    if (problems.length) throw new AgdError(`Cannot approve ${id}: the baseline in docs/ is inconsistent:\n  - ${problems.join("\n  - ")}`, { code: "BASELINE_INVALID" });
  }
  const fields = { status: "approved", approved_by: by, approved_at: nowIso() };
  if (note) fields.approval_note = note;
  if (cr.meta.baseline && cr.meta.baseline !== baseline.version) fields.approved_against_baseline = baseline.version;
  let warnings = [];
  const window = designWindow(root);
  if (direct) {
    // The window's CR owns exactly the files recorded in it; any other CR never takes them.
    const changed = changedNormativeFiles(root, gov);
    const recorded = new Set(window?.files ?? []);
    const files = window?.cr === id ? changed.filter((f) => recorded.has(f)) : changed.filter((f) => !recorded.has(f));
    const accepted = acceptBaseline(root, gov, cr, by, files);
    warnings = accepted.warnings;
    Object.assign(fields, { baseline_after: accepted.version, accepted_files: files });
  }
  const approved = move(cr, root, gov, "approved", fields);
  if (window?.cr === id) closeDesignWindow(root);
  return Object.assign(approved, { warnings });
}

export function rejectChange(root, gov, id, { by, reason }) {
  if (!by) throw new AgdError("Rejection requires --by <name>");
  const cr = findChange(root, gov, id);
  if (cr.state === "archived") throw new AgdError(`${id} is already archived`);
  const rejected = move(cr, root, gov, "archived", { status: "rejected", closed_by: by, closed_at: nowIso(), reason: reason ?? null });
  if (designWindow(root)?.cr === id) closeDesignWindow(root);
  return rejected;
}

// ---------------------------------------------------------------------------
// Design window: a human (`agd change design <CR>`) lets any agent edit the baseline for one proposed CR.
// The state lives under .engineering/ (human-only for agents); the guard plugin records each normative
// file edited inside the window, and approval accepts exactly those files.
// ---------------------------------------------------------------------------

export function designWindow(root) {
  const file = path.join(root, PATHS.designWindow);
  if (!existsSync(file)) return null;
  try {
    const w = readJsonc(file);
    return w?.cr ? { ...w, files: [w.files ?? []].flat() } : null;
  } catch {
    return null;
  }
}

export function openDesignWindow(root, gov, id, { by }) {
  const cr = findChange(root, gov, id);
  if (cr.state !== "proposed") throw new AgdError(`${id} is ${cr.state}; a design window opens only for proposed changes`);
  const current = designWindow(root);
  if (current?.cr === id) return current;
  if (current) {
    throw new AgdError(`A design window is already open for ${current.cr}. Approve, reject or close it first (agd change design --close).`, { code: "DESIGN_WINDOW_OPEN" });
  }
  const value = { cr: id, title: cr.meta.title ?? null, opened_at: nowIso(), opened_by: by ?? null, files: [] };
  writeJson(path.join(root, PATHS.designWindow), value);
  return value;
}

export function closeDesignWindow(root) {
  rmSync(path.join(root, PATHS.designWindow), { force: true });
}

/** Record a normative file edited inside the open window (deduplicated). Returns the window, or null when none is open. */
export function recordDesignEdit(root, rel) {
  const window = designWindow(root);
  if (!window) return null;
  const file = toPosix(rel).replace(/^\.\//, "");
  if (!window.files.includes(file)) {
    window.files = [...window.files, file].sort();
    writeJson(path.join(root, PATHS.designWindow), window);
  }
  return window;
}

/** Re-base proposed drafts whose target changed since drafting: refresh the lock (content must be re-reviewed). */
export function rebaseChange(root, gov, id) {
  const cr = findChange(root, gov, id);
  if (cr.state !== "proposed") throw new AgdError(`${id} is ${cr.state}; only proposed changes can be rebased`);
  const lock = {};
  const changed = [];
  for (const [target, entry] of Object.entries(cr.lock)) {
    const file = path.join(root, target);
    const current = existsSync(file) ? fileSha256(file) : null;
    if (current !== entry.base_sha256) changed.push(target);
    lock[target] = { base_sha256: current };
  }
  writeJson(path.join(cr.dir, "drafts.lock.json"), lock);
  return { cr, changed };
}

const BUMP_BY_TYPE = { structural: "major", feature: "minor", patch: "patch" };

/**
 * Apply the approved drafts to the normative baseline (human-only).
 * Fails without touching anything when a target changed after the draft was made.
 */
export function promoteChange(root, gov, id, { by, validate }) {
  if (!by) throw new AgdError("Promotion requires --by <name>");
  const cr = findChange(root, gov, id);
  if (cr.state !== "approved") throw new AgdError(`${id} is ${cr.state}; only approved changes can be promoted`);
  if (cr.meta.promoted_at) throw new AgdError(`${id} was already promoted at ${cr.meta.promoted_at}`);
  requireScope(gov, cr, "promote");
  const targets = cr.drafts.filter((d) => d !== ".gitkeep");
  const conflicts = [];
  for (const target of targets) {
    if (!matchAny(target, gov.normative_paths)) conflicts.push(`${target} (not a normative path)`);
    const file = path.join(root, target);
    const current = existsSync(file) ? fileSha256(file) : null;
    const base = cr.lock[target]?.base_sha256 ?? null;
    if (!(target in cr.lock)) conflicts.push(`${target} (missing from drafts.lock.json)`);
    else if (current !== base) conflicts.push(`${target} (changed since it was drafted)`);
  }
  if (conflicts.length) throw new AgdError(`Cannot promote ${id}:\n  - ${conflicts.join("\n  - ")}`, { code: "PROMOTE_CONFLICT" });

  const backups = new Map();
  for (const target of targets) {
    const file = path.join(root, target);
    backups.set(file, existsSync(file) ? readFileSync(file) : null);
    ensureDir(path.dirname(file));
    cpSync(path.join(cr.dir, "drafts", target), file);
  }
  const restoreDocs = () => {
    for (const [file, content] of backups) {
      if (content === null) rmSync(file, { force: true });
      else writeFileSync(file, content);
    }
  };
  let accepted;
  try {
    accepted = acceptBaseline(root, gov, cr, by, targets);
  } catch (error) {
    restoreDocs();
    throw error;
  }
  const { version, previous: baselineBefore, baselineFile, warnings } = accepted;
  const at = nowIso();
  const restore = () => {
    restoreDocs();
    if (baselineBefore === null) rmSync(baselineFile, { force: true });
    else writeFileSync(baselineFile, baselineBefore);
  };
  if (validate) {
    const problems = validate();
    if (problems.length) {
      restore();
      throw new AgdError(`Promotion of ${id} rolled back; the resulting baseline is invalid:\n  - ${problems.join("\n  - ")}`, { code: "PROMOTE_INVALID" });
    }
  }
  writeFileSync(cr.file, setFrontmatterFields(readFileSync(cr.file, "utf8"), { promoted_at: at, promoted_by: by, baseline_after: version }));
  return { cr: readChange(cr.dir, cr.state, root), version, files: targets, warnings };
}

export function closeChange(root, gov, id, { by, status = "implemented", note }) {
  if (!by) throw new AgdError("Closing requires --by <name>");
  if (!CHANGE_STATES.archived.includes(status)) throw new AgdError(`Unknown close status "${status}"`);
  const cr = findChange(root, gov, id);
  if (cr.state !== "approved") throw new AgdError(`${id} is ${cr.state}; only approved changes can be closed as ${status}`);
  const pending = cr.drafts.filter((d) => d !== ".gitkeep").length > 0 && !cr.meta.promoted_at;
  if (status === "implemented" && pending) throw new AgdError(`${id} has drafts that were never promoted. Run "agd change promote ${id}" first.`);
  return move(cr, root, gov, "archived", { status, closed_by: by, closed_at: nowIso(), close_note: note ?? null });
}

export function activeChange(root) {
  const file = path.join(root, PATHS.activeChange);
  if (!existsSync(file)) return null;
  try {
    return readJsonc(file);
  } catch {
    return null;
  }
}

export function startChange(root, gov, id, { by }) {
  const cr = findChange(root, gov, id);
  if (cr.state !== "approved") throw new AgdError(`${id} is ${cr.state}; only approved changes can be started`);
  const value = { id, title: cr.meta.title, started_at: nowIso(), started_by: by ?? null };
  writeJson(path.join(root, PATHS.activeChange), value);
  return value;
}

export function stopChange(root) {
  rmSync(path.join(root, PATHS.activeChange), { force: true });
}
