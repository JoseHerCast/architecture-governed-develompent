// Executable architecture rules ("fitness functions"): dependency constraints declared by the design
// (docs/architecture/rules.json, usually one rule per structural ADR) and checked on every edit (guard)
// and in CI (agd verify). Language-aware import extraction, no dependencies.
//
// {
//   "rules": [
//     { "id": "AR-1", "adr": "ADR-0002", "description": "The core never depends on adapters",
//       "from": ["src/core/**"],
//       "forbid_paths": ["src/adapters/**"],
//       "forbid_modules": ["sqlalchemy*", "requests*", "langchain_openai*"],
//       "except": ["src/core/legacy_importer.py"] }          <- known debt, explicit and reviewed
//   ],
//   "python_roots": ["src", "."]
// }
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { lsFiles } from "./git.mjs";
import { matchAny, matchGlob } from "./glob.mjs";
import { parseJsonc, sha256, toPosix } from "./util.mjs";

const LANG_BY_EXT = {
  ".py": "python",
  ".js": "js",
  ".jsx": "js",
  ".mjs": "js",
  ".cjs": "js",
  ".ts": "js",
  ".tsx": "js",
  ".mts": "js",
  ".cts": "js",
  ".go": "go",
  ".java": "jvm",
  ".kt": "jvm",
  ".kts": "jvm",
  ".cs": "csharp",
};

export function languageOf(file) {
  return LANG_BY_EXT[path.extname(file).toLowerCase()] ?? null;
}

export function loadRules(root, gov) {
  const rel = gov.normative?.architecture_rules;
  if (!rel) return { rules: [], file: null };
  const file = path.join(root, rel);
  if (!existsSync(file)) return { rules: [], file: rel, missing: true };
  const data = parseJsonc(readFileSync(file, "utf8"), rel);
  return { ...data, rules: Array.isArray(data.rules) ? data.rules : [], file: rel };
}

/** [{ spec, line, kind: "relative" | "module" }] */
export function extractImports(text, lang) {
  const out = [];
  const lines = text.split(/\r?\n/);
  const push = (spec, i, kind) => spec && out.push({ spec, line: i + 1, kind });
  if (lang === "python") {
    lines.forEach((l, i) => {
      const s = l.replace(/#.*$/, "");
      let m = /^\s*from\s+(\.+[\w.]*|[\w.]+)\s+import\s+(.+)$/.exec(s);
      if (m) {
        if (m[1].startsWith(".")) {
          // `from . import x` / `from ..pkg import y`: also consider each imported name as a submodule.
          const names = m[2].replace(/[()\\]/g, "").split(",").map((n) => n.trim().split(/\s+as\s+/)[0]).filter(Boolean);
          push(m[1], i, "relative");
          for (const n of names) if (n !== "*") push(`${m[1]}${m[1].endsWith(".") ? "" : "."}${n}`, i, "relative");
        } else push(m[1], i, "module");
        return;
      }
      m = /^\s*import\s+(.+)$/.exec(s);
      if (m) for (const part of m[1].split(",")) push(part.trim().split(/\s+as\s+/)[0], i, "module");
    });
  } else if (lang === "js") {
    const re = /(?:^|[^\w$.])(?:import|export)\s+(?:type\s+)?(?:[\w$*{}\s,]+?\s+from\s+)?["']([^"']+)["']|(?:require|import)\s*\(\s*["']([^"']+)["']\s*\)/g;
    lines.forEach((l, i) => {
      for (const m of l.matchAll(re)) {
        const spec = m[1] ?? m[2];
        push(spec, i, spec.startsWith(".") ? "relative" : "module");
      }
    });
    // Multi-line `import { a,\n b } from "x"`.
    const joined = text.replace(/\r?\n/g, " ");
    for (const m of joined.matchAll(/import\s+(?:type\s+)?\{[^}]*\}\s+from\s+["']([^"']+)["']/g)) {
      if (!out.some((o) => o.spec === m[1])) push(m[1], 0, m[1].startsWith(".") ? "relative" : "module");
    }
  } else if (lang === "go") {
    let block = false;
    lines.forEach((l, i) => {
      if (/^\s*import\s*\(/.test(l)) return void (block = true);
      if (block && /^\s*\)/.test(l)) return void (block = false);
      const m = block ? /^\s*(?:[\w.]+\s+)?"([^"]+)"/.exec(l) : /^\s*import\s+(?:[\w.]+\s+)?"([^"]+)"/.exec(l);
      if (m) push(m[1], i, "module");
    });
  } else if (lang === "jvm") {
    lines.forEach((l, i) => {
      const m = /^\s*import\s+(?:static\s+)?([\w.]+)(?:\.\*)?\s*;?\s*$/.exec(l);
      if (m) push(m[1], i, "module");
    });
  } else if (lang === "csharp") {
    lines.forEach((l, i) => {
      const m = /^\s*(?:global\s+)?using\s+(?:static\s+)?(?:\w+\s*=\s*)?([\w.]+)\s*;/.exec(l);
      if (m) push(m[1], i, "module");
    });
  }
  return out;
}

function goModulePath(root) {
  const f = path.join(root, "go.mod");
  if (!existsSync(f)) return null;
  return /^module\s+(\S+)/m.exec(readFileSync(f, "utf8"))?.[1] ?? null;
}

/** Repository-relative candidate paths an import may refer to (empty for third-party modules). */
export function candidatePaths(root, rel, imp, lang, cfg = {}) {
  const dir = path.posix.dirname(rel);
  const norm = (p) => path.posix.normalize(p).replace(/^\.\//, "");
  if (lang === "python") {
    if (imp.kind === "relative") {
      const dots = /^\.+/.exec(imp.spec)[0].length;
      let base = dir;
      for (let i = 1; i < dots; i++) base = path.posix.dirname(base);
      const rest = imp.spec.slice(dots).replace(/\./g, "/");
      const p = norm(rest ? `${base}/${rest}` : base);
      return [p, `${p}.py`, `${p}/__init__.py`];
    }
    const modPath = imp.spec.replace(/\./g, "/");
    return (cfg.python_roots ?? ["src", "."]).flatMap((r) => {
      const p = norm(r === "." || r === "" ? modPath : `${r}/${modPath}`);
      return [p, `${p}.py`, `${p}/__init__.py`];
    });
  }
  if (lang === "js") {
    if (imp.kind !== "relative") return [];
    const p = norm(`${dir}/${imp.spec}`);
    return [p, ...[".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"].map((e) => `${p}${e}`), ...["index.ts", "index.tsx", "index.js"].map((e) => `${p}/${e}`)];
  }
  if (lang === "go") {
    const mod = goModulePath(root);
    if (mod && (imp.spec === mod || imp.spec.startsWith(`${mod}/`))) {
      const p = imp.spec.slice(mod.length).replace(/^\//, "") || ".";
      return [p, `${p}/x.go`];
    }
    return [];
  }
  return [];
}

function ruleApplies(rule, rel) {
  return matchAny(rel, [rule.from ?? []].flat()) && !matchAny(rel, [rule.except ?? []].flat());
}

/** Check one file's content against the rules. Returns violations. */
export function checkContent(root, rulesDoc, rel, content) {
  const lang = languageOf(rel);
  if (!lang) return [];
  const rules = rulesDoc.rules.filter((r) => ruleApplies(r, rel));
  if (!rules.length) return [];
  const imports = extractImports(content, lang);
  const violations = [];
  for (const imp of imports) {
    const candidates = candidatePaths(root, rel, imp, lang, rulesDoc);
    for (const rule of rules) {
      const badPath = candidates.find((c) => matchAny(c, [rule.forbid_paths ?? []].flat()) || [rule.forbid_paths ?? []].flat().some((g) => matchGlob(`${c}/x`, g)));
      const badModule = imp.kind === "module" && [rule.forbid_modules ?? []].flat().some((g) => matchGlob(imp.spec, g) || matchGlob(imp.spec.split(/[./]/)[0], g));
      if ((badPath || badModule) && !violations.some((v) => v.rule === rule.id && v.line === imp.line)) {
        violations.push({
          rule: rule.id,
          adr: rule.adr ?? null,
          file: rel,
          line: imp.line,
          import: imp.spec,
          reason: badPath ? `imports ${badPath}, forbidden by ${rule.id}` : `imports module "${imp.spec}", forbidden by ${rule.id}`,
          description: rule.description ?? "",
        });
      }
    }
  }
  return violations;
}

export function checkFiles(root, gov, files) {
  const doc = loadRules(root, gov);
  if (!doc.rules.length) return { violations: [], checked: 0, rules: 0 };
  const targets = (files ?? lsFiles(root)).filter((f) => languageOf(f) && doc.rules.some((r) => ruleApplies(r, f)));
  const violations = [];
  for (const rel of targets) {
    const file = path.join(root, rel);
    if (!existsSync(file)) continue;
    violations.push(...checkContent(root, doc, toPosix(rel), readFileSync(file, "utf8")));
  }
  return { violations, checked: targets.length, rules: doc.rules.length };
}

export function formatViolation(v) {
  return `${v.file}:${v.line} ${v.reason}${v.adr ? ` (${v.adr})` : ""}${v.description ? ` — ${v.description}` : ""}`;
}

/** Validate the rules document itself against the baseline index. */
export function validateRules(doc, index) {
  const problems = [];
  const seen = new Set();
  for (const r of doc.rules) {
    if (!r.id) problems.push(`A rule in ${doc.file} has no id`);
    else if (seen.has(r.id)) problems.push(`Duplicate architecture rule ${r.id}`);
    seen.add(r.id);
    if (![r.from ?? []].flat().length) problems.push(`${r.id}: "from" is empty`);
    if (![r.forbid_paths ?? []].flat().length && ![r.forbid_modules ?? []].flat().length) problems.push(`${r.id}: forbids nothing`);
    if (exceptCoversFrom(r)) problems.push(`${r.id}: "except" covers every "from" pattern, so the rule can never fire; narrow the exception or remove the rule in a change request`);
    if (r.adr) {
      const adr = index.items.get(r.adr);
      if (!adr) problems.push(`${r.id} references unknown ${r.adr}`);
      else if (["superseded", "deprecated", "rejected"].includes(adr.status)) problems.push(`${r.id} enforces ${r.adr}, which is ${adr.status}`);
    }
  }
  return problems;
}

const CATCH_ALL = new Set(["**", "**/*", "**/**"]);

/** True when one except pattern matches at least everything `from` matches: identical, catch-all or a wider directory. */
function patternCovers(except, from) {
  if (except === from || CATCH_ALL.has(except)) return true;
  return except.endsWith("/**") && !/[*?{[]/.test(except.slice(0, -3)) && from.startsWith(except.slice(0, -2));
}

/** A rule whose exceptions cover all of its `from` patterns applies to no file at all. */
function exceptCoversFrom(rule) {
  const from = [rule.from ?? []].flat();
  const except = [rule.except ?? []].flat();
  return from.length > 0 && from.every((f) => except.some((e) => patternCovers(String(e), String(f))));
}

/** JSON with sorted keys: the same rule always serializes to the same text. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

/**
 * Registry of the accepted rules, as stored in baseline.json: { "AR-1": { sha256, except } }.
 * `sha256` fingerprints the rule without its exceptions; `except` is tracked on its own because every
 * added exception is a hole in the rule.
 */
export function ruleRegistry(doc) {
  const out = {};
  for (const rule of [...(doc?.rules ?? [])].filter((r) => r?.id).sort((a, b) => String(a.id).localeCompare(String(b.id)))) {
    const { except, ...rest } = rule;
    if (!(rule.id in out)) out[rule.id] = { sha256: sha256(canonical(rest)), except: [except ?? []].flat().map(String).sort() };
  }
  return out;
}

/** Delta between two rule registries: { added, removed, changed, except_added: [{ rule, pattern }] }. */
export function diffRules(before, after) {
  const ids = (reg) => Object.keys(reg).sort();
  const exceptAdded = [];
  for (const id of ids(after)) {
    const known = new Set(before[id]?.except ?? []);
    for (const pattern of after[id].except) if (!known.has(pattern)) exceptAdded.push({ rule: id, pattern });
  }
  return {
    added: ids(after).filter((id) => !before[id]),
    removed: ids(before).filter((id) => !after[id]),
    changed: ids(after).filter((id) => before[id] && before[id].sha256 !== after[id].sha256),
    except_added: exceptAdded,
  };
}
