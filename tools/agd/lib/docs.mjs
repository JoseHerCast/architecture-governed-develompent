// Builds an in-memory index of the normative baseline: requirements, business rules,
// non-functional requirements, contracts and architecture decisions, each with a stable ID.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { ID_PATTERN, INACTIVE_STATUSES, ITEM_STATUSES, loadComponents } from "./config.mjs";
import { parseFrontmatter } from "./frontmatter.mjs";
import { toPosix } from "./util.mjs";

const KIND_BY_PREFIX = { FR: "requirement", BR: "business-rule", NFR: "non-functional", CT: "contract", ADR: "decision" };
const HEADING = /^(#{1,6})\s+((?:FR|BR|NFR|CT)-\d{3,4})\b\s*[:\-–—.]?\s*(.*)$/;
const META = /^\s*(?:[-*]\s*)?(?:\*\*)?(status|superseded[ -]by|supersedes|owner|since)(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.+?)\s*$/i;

function idsIn(text) {
  return [...new Set(text.match(ID_PATTERN) ?? [])];
}

function normalizeKey(k) {
  return k.toLowerCase().replace(/[ -]/g, "_");
}

/** Parse "## FR-001: Title" sections out of a Markdown document. */
export function parseMarkdownItems(relFile, text) {
  const lines = text.split(/\r?\n/);
  const heads = [];
  lines.forEach((line, i) => {
    const m = HEADING.exec(line);
    if (m) heads.push({ level: m[1].length, id: m[2], title: m[3].trim(), line: i });
  });
  const anyHeading = /^(#{1,6})\s/;
  return heads.map((h) => {
    let end = lines.length;
    for (let j = h.line + 1; j < lines.length; j++) {
      const m = anyHeading.exec(lines[j]);
      if (m && m[1].length <= h.level) {
        end = j;
        break;
      }
    }
    const sectionLines = lines.slice(h.line, end);
    const meta = {};
    for (const l of sectionLines.slice(1)) {
      const m = META.exec(l);
      if (m) meta[normalizeKey(m[1])] = m[2].replace(/\*\*/g, "").trim();
    }
    const text = sectionLines.join("\n").trimEnd();
    const prefix = h.id.split("-")[0];
    return {
      id: h.id,
      kind: KIND_BY_PREFIX[prefix],
      title: h.title,
      status: (meta.status ?? "accepted").toLowerCase().split(/[\s(]/)[0],
      supersededBy: meta.superseded_by ? idsIn(meta.superseded_by) : [],
      supersedes: meta.supersedes ? idsIn(meta.supersedes) : [],
      refs: idsIn(text).filter((x) => x !== h.id),
      file: relFile,
      line: h.line + 1,
      text,
    };
  });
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
    refs: idsIn(body).filter((x) => x !== data.id),
    file: relFile,
    line: 1,
    text: /^#\s/.test(body.trim()) ? body.trim() : `# ${data.id}: ${data.title ?? ""}\n\n${body.trim()}`,
  };
}

/**
 * Index every normative item. Returns { items: Map, errors: [], warnings: [], sources: [] }.
 * Errors are structural problems that make the baseline ambiguous; the caller decides severity.
 */
export function buildIndex(root, gov) {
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
  const mdSources = [...(n.requirements ?? []), ...(n.business_rules ?? []), ...(n.non_functional ?? []), ...(n.architecture ?? [])];
  for (const rel of mdSources) {
    const file = path.join(root, rel);
    if (!existsSync(file)) {
      errors.push({ code: "MISSING_SOURCE", file: rel, message: `Normative source ${rel} does not exist` });
      continue;
    }
    sources.push(rel);
    if (!rel.endsWith(".md")) continue;
    for (const item of parseMarkdownItems(rel, readFileSync(file, "utf8"))) add(item);
  }

  if (n.decisions_dir) {
    const dir = path.join(root, n.decisions_dir);
    if (!existsSync(dir)) warnings.push({ code: "MISSING_SOURCE", message: `Decisions directory ${n.decisions_dir} does not exist` });
    for (const file of listFiles(dir, (f) => f.endsWith(".md") && !isTemplate(f))) {
      const rel = toPosix(path.relative(root, file));
      sources.push(rel);
      try {
        const adr = parseAdr(rel, readFileSync(file, "utf8"));
        if (!adr) errors.push({ code: "ADR_NO_FRONTMATTER", file: rel, message: `${rel}: ADR without front matter` });
        else add(adr);
      } catch (error) {
        errors.push({ code: "FRONTMATTER", file: rel, message: error.message });
      }
    }
  }

  if (n.contracts_dir) {
    for (const file of listFiles(path.join(root, n.contracts_dir), (f) => !isTemplate(f))) {
      const rel = toPosix(path.relative(root, file));
      sources.push(rel);
      if (!rel.endsWith(".md")) continue;
      const text = readFileSync(file, "utf8");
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
