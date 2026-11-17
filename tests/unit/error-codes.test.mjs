// docs/error-codes.md is the catalog of every code agd can emit. This test extracts the codes from the
// source and from the catalog and fails on any difference, in both directions.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CATALOG = "docs/error-codes.md";

function walk(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

/** The CLI with its libraries, and the guard plugin: everything that reports to a human, an agent or CI. */
const SOURCES = [...walk(path.join(ROOT, "tools/agd")).filter((f) => f.endsWith(".mjs")), path.join(ROOT, "harness/opencode/plugins/agd-guard.js")];

const CODE = "[A-Z][A-Z0-9_]+";
// How the source emits a code. Each pattern captures the code in group 1.
const EMITTERS = [
  // report.error("CODE", …) · report.warn(…) · report.note(…), also when the code is on the next line
  new RegExp(`\\.(?:error|warn|note)\\(\\s*["'](${CODE})["']`, "g"),
  // report[severity]("CODE", …): the level comes from a setting
  new RegExp(`\\[\\w+\\]\\(\\s*["'](${CODE})["']`, "g"),
  // new AgdError(…, { code: "CODE" }) and { code: "CODE", message } entries of the index and the guard
  new RegExp(`\\bcode:\\s*["'](${CODE})["']`, "g"),
  // DENY("AGD_CODE", …): runtime denials of the policy
  new RegExp(`\\bDENY\\(\\s*["'](${CODE})["']`, "g"),
  // problems.push(["CODE", …]): ID registry checks, thrown together
  new RegExp(`\\.push\\(\\[\\s*["'](${CODE})["']`, "g"),
  // A message that starts with its code: \`AGD_CODE: …\`, "✗ CODE: …"
  new RegExp("[`\"'](?:✗ )?([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+): ", "g"),
];

function emittedCodes() {
  const codes = new Map(); // code -> files that emit it
  for (const file of SOURCES) {
    const text = readFileSync(file, "utf8");
    for (const pattern of EMITTERS) {
      for (const m of text.matchAll(pattern)) {
        const rel = path.relative(ROOT, file).replace(/\\/g, "/");
        codes.set(m[1], [...new Set([...(codes.get(m[1]) ?? []), rel])]);
      }
    }
  }
  return codes;
}

/** Codes the catalog documents: the first cell of every table row, written as `CODE`. */
function documentedCodes() {
  const file = path.join(ROOT, CATALOG);
  assert.ok(existsSync(file), `${CATALOG} does not exist`);
  const codes = new Set();
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = new RegExp(`^\\|\\s*\`(${CODE})\`\\s*\\|`).exec(line);
    if (m) codes.add(m[1]);
  }
  return codes;
}

test("the extraction finds the codes of every emitter", () => {
  const codes = emittedCodes();
  // One known code per way of emitting, so a refactor that hides a whole family fails here.
  for (const known of ["UNKNOWN_REF", "DOC_MISSING", "CR_NOT_FOUND", "DUPLICATE_ID", "AGD_HUMAN_ONLY", "ID_REUSED", "AGD_MODEL_POLICY_VIOLATION", "VERIFICATION_FAILED", "AGD_PREFLIGHT_REQUIRED", "TRIVIAL_IMPLEMENTATION"]) {
    assert.ok(codes.has(known), `${known} not extracted from the source`);
  }
});

test("every code the source emits is in docs/error-codes.md", () => {
  const documented = documentedCodes();
  const missing = [...emittedCodes()].filter(([code]) => !documented.has(code)).map(([code, files]) => `${code} (${files.join(", ")})`);
  assert.deepEqual(missing, [], `Add a row to ${CATALOG} for each code:\n  ${missing.join("\n  ")}`);
});

test("docs/error-codes.md lists no code the source no longer emits", () => {
  const emitted = emittedCodes();
  const stale = [...documentedCodes()].filter((code) => !emitted.has(code));
  assert.deepEqual(stale, [], `Remove from ${CATALOG} (or restore in the source): ${stale.join(", ")}`);
});
