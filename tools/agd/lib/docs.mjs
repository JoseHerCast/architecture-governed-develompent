// Builds an in-memory index of the normative baseline: requirements, business rules,
// non-functional requirements, contracts and architecture decisions, each with a stable ID.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { ID_PATTERN, INACTIVE_STATUSES, INLINE_ITEM_PREFIXES, ITEM_STATUSES, KIND_BY_PREFIX, featureMapDir, loadComponents, nonNormativeGlobs } from "./config.mjs";
import { parseFrontmatter } from "./frontmatter.mjs";
import { literalPrefix, matchAny, matchGlob } from "./glob.mjs";
import { sha256, toPosix } from "./util.mjs";

const INLINE_ID = String.raw`(?:${INLINE_ITEM_PREFIXES.join("|")})-\d+`;
const HEADING = new RegExp(String.raw`^(#{1,6})\s+(?:\*\*)?(${INLINE_ID})\b(?:\*\*)?\s*[:\-–—.]?\s*(.*)$`);
// BMAD also defines items as bold bullets: "- **NFR-2**: p95 latency below 2 s".
const BULLET = new RegExp(String.raw`^(\s*)[-*]\s+\*\*(${INLINE_ID})\b[^*]*\*\*\s*[:\-–—.]?\s*(.*)$`);
const META = /^\s*(?:[-*]\s*)?(?:\*\*)?(status|superseded[ -]by|supersedes|owner|since)(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.+?)\s*$/i;

// Lines that carry an item's lifecycle, not its meaning: they never count as a rewrite of the body.
const BODY_META = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:status|superseded[ _-]by|supersedes|owner|since)(?:\*\*)?\s*:/i;

/**
 * Fingerprint of an item's body: its indexed text without the heading line (the title is tracked on its
 * own) and without lifecycle lines, with LF line endings and no trailing whitespace.
 */
export function bodyHash(item) {
  const lines = String(item?.text ?? "").split(/\r?\n/).slice(1);
  return sha256(lines.filter((l) => !BODY_META.test(l)).map((l) => l.trimEnd()).join("\n").trim());
}

function idsIn(text) {
  return [...new Set(text.match(ID_PATTERN) ?? [])];
}

function normalizeKey(k) {
  return k.toLowerCase().replace(/[ -]/g, "_");
}

function makeItem(relFile, id, title, sectionLines, line) {
  const meta = {};
  for (const l of sectionLines.slice(1)) {
    const m = META.exec(l);
    if (m) meta[normalizeKey(m[1])] = m[2].replace(/\*\*/g, "").trim();
  }
  const text = sectionLines.join("\n").trimEnd();
  return {
    id,
    kind: KIND_BY_PREFIX[id.split("-")[0]],
    title: title.replace(/\*\*/g, "").trim(),
    status: (meta.status ?? "accepted").toLowerCase().split(/[\s(]/)[0],
    supersededBy: meta.superseded_by ? idsIn(meta.superseded_by) : [],
    supersedes: meta.supersedes ? idsIn(meta.supersedes) : [],
    refs: idsIn(text).filter((x) => x !== id),
    file: relFile,
    line: line + 1,
    text,
  };
}

/** Parse "## FR-001: Title" sections and "- **FR-1**: …" bullets out of a Markdown document. */
export function parseMarkdownItems(relFile, text) {
  const lines = text.split(/\r?\n/);
  const anyHeading = /^(#{1,6})\s/;
  const items = [];
  let fence = false;
  lines.forEach((line, i) => {
    if (/^\s*```/.test(line)) fence = !fence;
    if (fence) return;
    const h = HEADING.exec(line);
    if (h) {
      const level = h[1].length;
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        const m = anyHeading.exec(lines[j]);
        if (m && m[1].length <= level) {
          end = j;
          break;
        }
      }
      items.push(makeItem(relFile, h[2], h[3], lines.slice(i, end), i));
      return;
    }
    const b = BULLET.exec(line);
    if (b) {
      const indent = b[1].length;
      let end = i + 1;
      while (end < lines.length && lines[end].trim() !== "" && !anyHeading.test(lines[end]) && !(new RegExp(`^\\s{0,${indent}}[-*]\\s`).test(lines[end]))) end++;
      items.push(makeItem(relFile, b[2], b[3], lines.slice(i, end), i));
    }
  });
  return items;
}

function listFiles(dir, filter) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, filter));
    else if (filter(entry)) out.push(full);
  }
  return out.sort();
}

function isTemplate(name) {
  return /^(_|template|readme)/i.test(name);
}

export function parseAdr(relFile, text) {
  const { data, body } = parseFrontmatter(text, relFile);
  if (!data) return null;
  const toList = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  return {
    id: data.id,
    kind: "decision",
    title: data.title ?? "",
    status: String(data.status ?? "proposed").toLowerCase(),
    supersedes: toList(data.supersedes),
    supersededBy: toList(data.superseded_by),
    date: data.date ?? null,
    // "enforcement: review-only": the decision is upheld by human review; no executable rule is expected.
    enforcement: data.enforcement == null ? null : String(data.enforcement).trim().toLowerCase(),
    refs: idsIn(body).filter((x) => x !== data.id),
    file: relFile,
    line: 1,
    text: /^#\s/.test(body.trim()) ? body.trim() : `# ${data.id}: ${data.title ?? ""}\n\n${body.trim()}`,
  };
}

/**
 * Index every normative item. Returns { items: Map, errors: [], warnings: [], sources: [] }.
 * Errors are structural problems that make the baseline ambiguous; the caller decides severity.
 * `overlay` (Map: repository-relative path -> file to read instead) indexes the baseline as it would be
 * with those files in place, without writing anything (the drafts of a change request).
 */
export function buildIndex(root, gov, { overlay = new Map() } = {}) {
  const read = (rel) => readFileSync(overlay.get(rel) ?? path.join(root, rel), "utf8");
  /** Files under a directory (on disk plus the overlay) as sorted repository-relative paths. */
  const filesUnder = (relDir, filter) => {
    const dir = relDir.replace(/\/$/, "");
    const found = listFiles(path.join(root, dir), filter).map((f) => toPosix(path.relative(root, f)));
    const extra = [...overlay.keys()].filter((rel) => rel.startsWith(`${dir}/`) && filter(path.posix.basename(rel)));
    return [...new Set([...found, ...extra])].sort();
  };
  const items = new Map();
  const errors = [];
  const warnings = [];
  const sources = [];
  const add = (item) => {
    if (!item.id) {
      errors.push({ code: "MISSING_ID", file: item.file, message: `${item.file}: document without an "id"` });
      return;
    }
    if (items.has(item.id)) {
      const prev = items.get(item.id);
      errors.push({
        code: "DUPLICATE_ID",
        id: item.id,
        file: item.file,
        message: `${item.id} is defined twice: ${prev.file}:${prev.line} and ${item.file}:${item.line}`,
      });
      return;
    }
    items.set(item.id, item);
  };

  const n = gov.normative;
  const decisionsDir = n.decisions_dir ? `${n.decisions_dir.replace(/\/$/, "")}/` : null;
  const contractsDir = n.contracts_dir ? `${n.contracts_dir.replace(/\/$/, "")}/` : null;
  const mdSources = new Set();
  for (const glob of gov.normative_paths ?? []) {
    const base = literalPrefix(glob).replace(/\/$/, "");
    const dir = path.join(root, base);
    const onDisk = !existsSync(dir) ? [] : statSync(dir).isDirectory() ? listFiles(dir, (f) => f.endsWith(".md")) : [dir];
    for (const rel of [...onDisk.map((file) => toPosix(path.relative(root, file))), ...overlay.keys()]) {
      if (!matchGlob(rel, glob) || !rel.endsWith(".md")) continue;
      if ((decisionsDir && rel.startsWith(decisionsDir)) || (contractsDir && rel.startsWith(contractsDir))) continue;
      if (matchAny(rel, n.index_exclude ?? [])) continue;
      // The feature map names journeys in its headings, but it describes them; it never defines them.
      if (matchAny(rel, nonNormativeGlobs(gov))) continue;
      mdSources.add(rel);
    }
  }
  // Legacy explicit source lists (projects created by agd 0.1/0.2) must still exist if declared.
  for (const rel of [...(n.requirements ?? []), ...(n.business_rules ?? []), ...(n.non_functional ?? []), ...(n.architecture ?? [])]) {
    if (!existsSync(path.join(root, rel))) warnings.push({ code: "MISSING_SOURCE", message: `Declared normative source ${rel} does not exist` });
  }
  for (const rel of [...mdSources].sort()) {
    sources.push(rel);
    for (const item of parseMarkdownItems(rel, read(rel))) add(item);
  }

  if (n.decisions_dir) {
    const dir = path.join(root, n.decisions_dir);
    if (!existsSync(dir)) warnings.push({ code: "MISSING_SOURCE", message: `Decisions directory ${n.decisions_dir} does not exist` });
    for (const rel of filesUnder(n.decisions_dir, (f) => f.endsWith(".md") && !isTemplate(f))) {
      sources.push(rel);
      try {
        const adr = parseAdr(rel, read(rel));
        if (!adr) errors.push({ code: "ADR_NO_FRONTMATTER", file: rel, message: `${rel}: ADR without front matter` });
        else add(adr);
      } catch (error) {
        errors.push({ code: "FRONTMATTER", file: rel, message: error.message });
      }
    }
  }

  if (n.contracts_dir) {
    for (const rel of filesUnder(n.contracts_dir, (f) => !isTemplate(f))) {
      sources.push(rel);
      if (!rel.endsWith(".md")) continue;
      const text = read(rel);
      let fm = null;
      try {
        fm = parseFrontmatter(text, rel).data;
      } catch (error) {
        errors.push({ code: "FRONTMATTER", file: rel, message: error.message });
      }
      if (fm?.id) {
        add({
          id: fm.id,
          kind: "contract",
          title: fm.title ?? "",
          status: String(fm.status ?? "accepted").toLowerCase(),
          supersedes: [],
          supersededBy: fm.superseded_by ? [fm.superseded_by].flat() : [],
          refs: idsIn(text).filter((x) => x !== fm.id),
          file: rel,
          line: 1,
          text,
        });
      } else {
        for (const item of parseMarkdownItems(rel, text)) add(item);
      }
    }
  }

  // Status vocabulary.
  for (const item of items.values()) {
    if (!ITEM_STATUSES.includes(item.status)) {
      errors.push({ code: "BAD_STATUS", id: item.id, file: item.file, message: `${item.id}: unknown status "${item.status}" (use ${ITEM_STATUSES.join(", ")})` });
    }
  }
  return { items, errors, warnings, sources, components: loadComponents(root, gov) };
}

export function isActive(item) {
  return item && !INACTIVE_STATUSES.includes(item.status);
}

// ---------------------------------------------------------------------------
// Feature map (verification.feature_map_dir): one Markdown file per user journey, saying how to reach and drive
// it in the running app. Derived and non-normative: read for advice (agd verify) and for the work order (agd plan).
// ---------------------------------------------------------------------------

/** Required sections of an entry, as "## <name>" headings ("## Driving it with control-app" is "Driving it"). */
export const FEATURE_MAP_SECTIONS = ["Sub-features", "How to get to it", "Driving it", "Gotchas"];
const JOURNEY_ID = /\bUJ-\d+\b/;

/** One entry: { file, journey, sections: { name: verbatim text }, missing: [section names] }. */
export function parseFeatureEntry(relFile, text) {
  let fm = null;
  let body = text;
  try {
    const parsed = parseFrontmatter(text, relFile);
    fm = parsed.data;
    body = parsed.body;
  } catch {
    fm = null;
  }
  const lines = body.split(/\r?\n/);
  const firstHeading = lines.find((l) => /^#{1,6}\s/.test(l)) ?? "";
  const journey = String(fm?.journey ?? fm?.id ?? "").match(JOURNEY_ID)?.[0] ?? firstHeading.match(JOURNEY_ID)?.[0] ?? null;
  const sections = {};
  let current = null;
  let fence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) fence = !fence;
    const h = fence ? null : /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      current = FEATURE_MAP_SECTIONS.find((name) => h[1].toLowerCase().startsWith(name.toLowerCase())) ?? null;
      if (current) sections[current] = [];
      continue;
    }
    if (!fence && /^#\s/.test(line)) current = null;
    if (current) sections[current].push(line);
  }
  const trimmed = Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, v.join("\n").replace(/^\s*\n/, "").trimEnd()]));
  return { file: relFile, journey, sections: trimmed, missing: FEATURE_MAP_SECTIONS.filter((name) => !(name in trimmed)) };
}

/**
 * The project's feature map: { dir, used, entries }. `used` is true when the directory exists or a control CLI is
 * configured; projects that use neither never hear about it. The README in the directory is its index, not an entry.
 */
export function featureMap(root, gov) {
  const dir = featureMapDir(gov);
  const abs = dir ? path.join(root, dir) : null;
  const exists = Boolean(abs && existsSync(abs) && statSync(abs).isDirectory());
  const used = exists || Boolean(String(gov.verification?.control_cli ?? "").trim());
  const entries = exists
    ? readdirSync(abs)
        .filter((f) => f.endsWith(".md") && !isTemplate(f) && statSync(path.join(abs, f)).isFile())
        .sort()
        .map((f) => parseFeatureEntry(`${dir}/${f}`, readFileSync(path.join(abs, f), "utf8")))
    : [];
  return { dir, used, entries };
}
