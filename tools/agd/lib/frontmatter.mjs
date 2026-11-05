// A deliberately small YAML-subset front-matter parser.
// Supported values: strings (bare or quoted), null/~/empty, true/false, inline lists [a, b],
// and block lists ("key:" followed by "  - item" lines). Anything else is an error, so
// documents stay predictable for both humans and agents.

import { AgdError } from "./util.mjs";

const FENCE = /^---\s*$/;

export function splitFrontmatter(text) {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  if (!FENCE.test(lines[0] ?? "")) return { raw: null, body: text, bodyLine: 1 };
  for (let i = 1; i < lines.length; i++) {
    if (FENCE.test(lines[i])) {
      return {
        raw: lines.slice(1, i).join("\n"),
        body: lines.slice(i + 1).join("\n"),
        bodyLine: i + 2,
      };
    }
  }
  return { raw: null, body: text, bodyLine: 1 };
}

function parseScalar(value) {
  const v = value.trim();
  if (v === "" || v === "~" || v === "null") return null;
  if (v === "true") return true;
  if (v === "false") return false;
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  if (v.startsWith("[") && v.endsWith("]")) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((x) => parseScalar(x)).filter((x) => x !== null);
  }
  return v;
}

export function parseFrontmatter(text, source = "<document>") {
  const { raw, body, bodyLine } = splitFrontmatter(text);
  if (raw === null) return { data: null, body, bodyLine };
  const data = {};
  let listKey = null;
  raw.split("\n").forEach((line, idx) => {
    const noComment = line.replace(/\s+#.*$/, "");
    if (!noComment.trim()) return;
    const item = /^\s+-\s+(.*)$/.exec(noComment);
    if (item && listKey) {
      data[listKey] ??= [];
      data[listKey].push(parseScalar(item[1]));
      return;
    }
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(noComment);
    if (!kv) {
      throw new AgdError(`${source}: unsupported front matter syntax on line ${idx + 2}: "${line}"`, {
        code: "FRONTMATTER",
      });
    }
    const [, key, value] = kv;
    if (value.trim() === "") {
      data[key] = null; // becomes a list if "  - item" lines follow
      listKey = key;
    } else {
      data[key] = parseScalar(value);
      listKey = null;
    }
  });
  return { data, body, bodyLine };
}

function formatScalar(value) {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(formatScalar).join(", ")}]`;
  if (typeof value === "boolean") return String(value);
  const s = String(value);
  return /^[\w./@#+-][\w ./@#:+-]*$/.test(s) && !/:\s/.test(s) && s.trim() === s ? s : JSON.stringify(s);
}

/** Set (or add) top-level keys in a document's front matter, keeping other lines and the body intact. */
export function setFrontmatterFields(text, fields) {
  const { raw, body } = splitFrontmatter(text);
  const lines = raw === null ? [] : raw.split("\n");
  for (const [key, value] of Object.entries(fields)) {
    const rendered = `${key}: ${formatScalar(value)}`;
    const idx = lines.findIndex((l) => new RegExp(`^${key}\\s*:`).test(l));
    if (idx === -1) {
      lines.push(rendered);
      continue;
    }
    // Drop any block-list continuation lines that belonged to the old value.
    let end = idx + 1;
    while (end < lines.length && /^\s+-\s+/.test(lines[end])) end++;
    lines.splice(idx, end - idx, rendered);
  }
  return `---\n${lines.join("\n")}\n---\n${raw === null ? text : body}`;
}

export function renderFrontmatter(fields) {
  return `---\n${Object.entries(fields)
    .map(([k, v]) => `${k}: ${formatScalar(v)}`)
    .join("\n")}\n---\n`;
}
