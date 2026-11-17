// Regression fixtures of the architecture rules: the mistake that motivated a rule, kept as virtual files in
// .engineering/rule-fixtures/<name>.json, so the rule cannot be loosened without the checks gate noticing.
//
// { "rule": "AR-1", "files": { "src/core/service.ts": "import { db } from \"../adapters/db\";\n" },
//   "expect": "violation", "note": "CR-0007: the core imported the database adapter" }
//
// Only architecture rules, which agd evaluates itself. The files never touch the disk: they overlay the working tree
// (a virtual file "exists" for import resolution), and each fixture is checked against its own rule only.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { checkContent, languageOf, loadJsAliases, loadRules } from "./archrules.mjs";
import { PATHS } from "./config.mjs";
import { parseJsonc } from "./util.mjs";

export const FIXTURE_EXPECT = "violation";

/** Text of a fixture file: UTF-8 (BOM or not), or UTF-16 with a BOM, which PowerShell 5's ">" writes. */
function readText(file) {
  const buf = readFileSync(file);
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString("utf16le");
  if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2)).swap16().toString("utf16le");
  return buf.toString("utf8").replace(/^﻿/, "");
}

/** A repository-relative POSIX path inside the repository: no absolute path, no "..", no backslash. */
const safePath = (p) => typeof p === "string" && p.length > 0 && !p.includes("\\") && !path.posix.isAbsolute(p) && !/^[A-Za-z]:/.test(p) && !p.split("/").some((s) => s === ".." || s === "." || s === "");

/** Why a parsed fixture is malformed, or null. */
function shapeProblem(fx) {
  if (!fx || typeof fx !== "object" || Array.isArray(fx)) return "it is not a JSON object";
  if (typeof fx.rule !== "string" || !fx.rule.trim()) return '"rule" must be the id of an architecture rule ("AR-1")';
  if (!fx.files || typeof fx.files !== "object" || Array.isArray(fx.files) || !Object.keys(fx.files).length) return '"files" must map at least one repository path to its content';
  for (const [p, content] of Object.entries(fx.files)) {
    if (!safePath(p)) return `"${p}" is not a repository-relative path (forward slashes, no "..")`;
    if (typeof content !== "string") return `the content of "${p}" must be a string`;
  }
  if (fx.expect !== undefined && fx.expect !== FIXTURE_EXPECT) return `"expect" must be "${FIXTURE_EXPECT}" (the only expectation agd checks)`;
  return null;
}

/**
 * Check every fixture against its rule. Returns { errors: [{ code, message, file }], notes, checked }:
 * RULE_FIXTURE_INVALID, RULE_FIXTURE_UNKNOWN_RULE, RULE_FIXTURE_NOT_CAUGHT; a RULE_FIXTURES_OK note lists the passing ones.
 */
export function checkRuleFixtures(root, gov) {
  const dir = path.join(root, PATHS.ruleFixtures);
  const out = { errors: [], notes: [], checked: 0 };
  // The same emitters as verify's report, so docs/error-codes.md is checked against these codes too.
  const r = {
    error: (code, message, file) => out.errors.push({ code, message: file ? `${file}: ${message}` : message, ...(file ? { file } : {}) }),
    note: (code, message) => out.notes.push({ code, message }),
  };
  if (!existsSync(dir)) return out;
  const names = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  if (!names.length) return out;
  let doc;
  try {
    doc = loadRules(root, gov);
  } catch (error) {
    r.error("ARCH_RULES_INVALID", `${error.message}: the rule fixtures cannot be checked`);
    return out;
  }
  const rules = new Map(doc.rules.filter((r) => r?.id).map((r) => [String(r.id), r]));
  const aliases = loadJsAliases(root);
  const passed = [];
  for (const name of names) {
    const rel = `${PATHS.ruleFixtures}/${name}`;
    const label = name.replace(/\.json$/, "");
    out.checked++;
    let fx;
    try {
      fx = parseJsonc(readText(path.join(dir, name)), rel);
    } catch (error) {
      r.error("RULE_FIXTURE_INVALID", `not valid JSON (${error.message})`, rel);
      continue;
    }
    const problem = shapeProblem(fx);
    if (problem) {
      r.error("RULE_FIXTURE_INVALID", problem, rel);
      continue;
    }
    const rule = rules.get(fx.rule);
    if (!rule) {
      r.error("RULE_FIXTURE_UNKNOWN_RULE", `${fx.rule} is not a rule of ${doc.file ?? "the architecture rules"}${rules.size ? ` (rules: ${[...rules.keys()].join(", ")})` : ""}: fix the id, or delete the fixture (human-only) when the rule is removed`, rel);
      continue;
    }
    const files = Object.keys(fx.files);
    const virtual = new Set(files);
    const exists = (p) => virtual.has(p) || files.some((f) => f.startsWith(`${p}/`)) || existsSync(path.join(root, p));
    const single = { ...doc, rules: [rule], js_aliases: aliases };
    const caught = files.some((f) => languageOf(f) && checkContent(root, single, f, fx.files[f], { exists }).some((v) => v.rule === rule.id));
    if (caught) passed.push(`${label} (${rule.id})`);
    else {
      const unread = files.filter((f) => !languageOf(f));
      r.error(
        "RULE_FIXTURE_NOT_CAUGHT",
        `${rule.id} does not flag this fixture any more${fx.note ? ` (${fx.note})` : ""}: the rule was loosened (an except, a wider allow-list, a narrower "from") or the fixture does not reproduce the mistake${unread.length ? `; the import checker reads none of ${unread.join(", ")}` : ""}. Restore the rule, or (human) change the fixture`,
        rel,
      );
    }
  }
  if (passed.length) r.note("RULE_FIXTURES_OK", `${passed.length} rule fixture(s) still caught by their rule: ${passed.join(", ")}`);
  return out;
}
