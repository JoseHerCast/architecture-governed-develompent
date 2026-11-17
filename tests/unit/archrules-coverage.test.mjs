// allow_only rules, path aliases, and the warnings that show what the executable rules do not cover.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkContent, describeRule, loadJsAliases, validateRules } from "../../tools/agd/lib/archrules.mjs";
import { loadGovernance } from "../../tools/agd/lib/config.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { verifyProject } from "../../tools/agd/lib/verify.mjs";

const tmp = () => mkdtempSync(path.join(os.tmpdir(), "agd-arch-"));

test("allow_only rules: project imports outside the allowed globs and unlisted modules are violations", () => {
  const root = tmp();
  for (const f of ["src/core/util.ts", "src/ports/p.ts", "src/adapters/db.ts", "src/bridge/x.ts", "src/core/a.py", "src/bridge/y.py", "src/ports/q.py"]) {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    writeFileSync(path.join(root, f), "");
  }
  const doc = {
    python_roots: ["src", "."],
    rules: [{ id: "AR-9", adr: "ADR-0001", description: "Core talks to ports only", from: ["src/core/**"], allow_only_paths: ["src/ports/**"], allow_only_modules: ["zod", "typing"] }],
  };
  const v = (file, content) => checkContent(root, doc, file, content).map((x) => x.reason);
  assert.deepEqual(v("src/core/a.ts", 'import { p } from "../ports/p";\nimport { u } from "./util";\nimport { z } from "zod";\n'), [], "allowed paths, own area and listed modules pass");
  assert.match(v("src/core/a.ts", 'import { x } from "../bridge/x";\n')[0], /src\/bridge\/x.*AR-9/, "a new bridge module is denied by default");
  assert.equal(v("src/core/a.ts", 'import { db } from "../adapters/db";\n').length, 1, "no forbid_paths needed");
  assert.match(v("src/core/a.ts", 'import axios from "axios";\n')[0], /module "axios".*AR-9/);
  assert.equal(v("src/core/a.py", "from bridge.y import thing\n").length, 1, "python module imports resolved through python_roots");
  assert.deepEqual(v("src/core/a.py", "from ports.q import Port\nfrom .util import x\nimport typing\n"), []);
  assert.equal(v("src/core/a.py", "import requests\n").length, 1, "an external module that is not listed");
  assert.deepEqual(v("src/adapters/db.ts", 'import axios from "axios";\n'), [], "only files matched by from");

  // Paths only: external modules stay unrestricted. Mixed with forbid_*: both apply.
  const pathsOnly = { rules: [{ id: "AR-10", from: ["src/core/**"], allow_only_paths: ["src/ports/**"], forbid_modules: ["axios"] }] };
  const w = (content) => checkContent(root, pathsOnly, "src/core/a.ts", content).map((x) => x.reason);
  assert.deepEqual(w('import { z } from "zod";\n'), []);
  assert.equal(w('import axios from "axios";\n').length, 1);
  assert.equal(w('import { x } from "../bridge/x";\n').length, 1);
});

test("validateRules: a rule needs forbid_* or allow_only_*; allow_only lists must be lists of strings", () => {
  const problems = (rules) => validateRules({ file: "docs/architecture/rules.json", rules }, { items: new Map() });
  assert.deepEqual(problems([{ id: "AR-1", from: ["src/core/**"], allow_only_paths: ["src/ports/**"] }]), []);
  assert.deepEqual(problems([{ id: "AR-2", from: ["src/core/**"], allow_only_modules: [], forbid_paths: ["src/adapters/**"] }]), [], "mixing is allowed; an empty allow list allows nothing");
  assert.ok(problems([{ id: "AR-3", from: ["src/core/**"] }]).some((p) => /AR-3: forbids nothing/.test(p)));
  assert.ok(problems([{ id: "AR-4", from: ["src/core/**"], allow_only_paths: [1] }]).some((p) => /AR-4: "allow_only_paths" must be a list of strings/.test(p)));
  assert.ok(problems([{ id: "AR-5", from: ["src/core/**"], allow_only_modules: { a: 1 } }]).some((p) => /AR-5: "allow_only_modules" must be a list of strings/.test(p)));
});

test("TypeScript/JavaScript path aliases from tsconfig.json are checked like relative imports", () => {
  const root = tmp();
  writeFileSync(
    path.join(root, "tsconfig.json"),
    '{\n  // comments and trailing commas are tolerated\n  "extends": "./nope.json",\n  "compilerOptions": { "baseUrl": "./src", "paths": { "@/*": ["*"], "@db": ["adapters/db/index.ts"], }, },\n}\n',
  );
  assert.deepEqual(loadJsAliases(root), [{ pattern: "@/*", targets: ["src/*"] }, { pattern: "@db", targets: ["src/adapters/db/index.ts"] }]);
  const doc = { rules: [{ id: "AR-1", from: ["src/core/**"], forbid_paths: ["src/adapters/**"] }, { id: "AR-2", from: ["src/ui/**"], allow_only_paths: ["src/core/**"] }] };
  const v = (file, content) => checkContent(root, doc, file, content).map((x) => x.reason);
  assert.match(v("src/core/a.ts", 'import { db } from "@/adapters/db";\n')[0], /src\/adapters\/db.*AR-1/);
  assert.equal(v("src/core/a.ts", 'import db from "@db";\n').length, 1);
  assert.deepEqual(v("src/core/a.ts", 'import { p } from "@/core/ports";\nimport x from "@scope/pkg";\n'), []);
  assert.equal(v("src/ui/a.tsx", 'import { db } from "@/adapters/db";\n').length, 1, "aliases count as project paths for allow_only");
  assert.deepEqual(v("src/ui/a.tsx", 'import { c } from "@/core/c";\nimport React from "react";\n'), []);

  const js = tmp();
  writeFileSync(path.join(js, "jsconfig.json"), '{ "compilerOptions": { "paths": { "~/*": ["./lib/*"] } } }');
  assert.deepEqual(loadJsAliases(js), [{ pattern: "~/*", targets: ["lib/*"] }], "jsconfig.json; paths are relative to the config without baseUrl");
  assert.deepEqual(loadJsAliases(tmp()), []);
  writeFileSync(path.join(js, "jsconfig.json"), "{ not json");
  assert.deepEqual(loadJsAliases(js), [], "an unreadable config resolves no alias");
});

test("verify shows what the rules do not cover: ADRs without a rule, unsupported files, rules matching nothing", () => {
  const root = path.join(tmp(), "p");
  initProject(root, { bmad: false });
  const gov = loadGovernance(root);
  const adr = (id, extra = "") => `---\nid: ${id}\ntitle: T ${id}\nstatus: accepted\n${extra}---\n\n# ${id}: T\n`;
  const dir = path.join(root, "docs/architecture/adr");
  writeFileSync(path.join(dir, "ADR-0002-ruled.md"), adr("ADR-0002"));
  writeFileSync(path.join(dir, "ADR-0003-unruled.md"), adr("ADR-0003"));
  writeFileSync(path.join(dir, "ADR-0004-review-only.md"), adr("ADR-0004", "enforcement: review-only\n"));
  writeFileSync(path.join(dir, "ADR-0005-body-marker.md"), `${adr("ADR-0005")}\nEnforcement: review-only\n`);
  writeFileSync(path.join(dir, "ADR-0006-proposed.md"), adr("ADR-0006").replace("accepted", "proposed"));
  writeFileSync(
    path.join(root, "docs/architecture/rules.json"),
    JSON.stringify({
      rules: [
        { id: "AR-1", adr: "ADR-0002", from: ["src/core/**"], forbid_paths: ["src/adapters/**"] },
        { id: "AR-2", from: ["native/**"], forbid_modules: ["x"] },
        { id: "AR-3", from: ["nowhere/**"], forbid_modules: ["x"] },
      ],
    }),
  );
  mkdirSync(path.join(root, "src/core"), { recursive: true });
  mkdirSync(path.join(root, "native"), { recursive: true });
  writeFileSync(path.join(root, "src/core/a.py"), "import os\n");
  writeFileSync(path.join(root, "src/core/notes.md"), "not code\n");
  for (const f of ["a.rs", "b.rs", "c.rb", "d.php", "e.swift", "f.dart"]) writeFileSync(path.join(root, "native", f), "");
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "-A"], { cwd: root });
  const { report } = verifyProject(root, gov);
  assert.deepEqual(report.errors, []);
  const of = (code) => report.warnings.filter((w) => w.code === code).map((w) => w.message);
  assert.equal(of("ADR_WITHOUT_RULE").length, 1, of("ADR_WITHOUT_RULE").join("\n"));
  assert.match(of("ADR_WITHOUT_RULE")[0], /ADR-0003.*Enforcement: review-only/);
  assert.equal(of("RULE_UNSUPPORTED_FILES").length, 1);
  assert.match(of("RULE_UNSUPPORTED_FILES")[0], /AR-2.*6 file\(s\).*native\/a\.rs, native\/b\.rs, native\/c\.rb, native\/d\.php, native\/e\.swift(?!, native\/f)/);
  assert.deepEqual(of("RULE_MATCHES_NOTHING").map((m) => /AR-\d/.exec(m)[0]), ["AR-3"]);
});

test("the seeded ADR-0001 is marked review-only and the ADR README explains the marker", () => {
  const root = path.join(tmp(), "p");
  initProject(root, { bmad: false });
  const { report } = verifyProject(root, loadGovernance(root));
  assert.ok(!report.warnings.some((w) => w.code === "ADR_WITHOUT_RULE"), "a fresh project carries no ADR_WITHOUT_RULE");
  assert.match(readFileSync(path.join(root, "docs/architecture/adr/README.md"), "utf8"), /enforcement: review-only/);
  assert.match(describeRule({ id: "AR-1", from: ["a/**"], allow_only_paths: ["b/**"], allow_only_modules: ["zod"] }), /may import only b\/\*\*, module zod/);
});
