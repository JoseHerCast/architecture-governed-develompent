import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkContent, checkFiles, extractImports, loadRules, validateRules } from "../../tools/agd/lib/archrules.mjs";
import { loadGovernance } from "../../tools/agd/lib/config.mjs";
import { buildIndex } from "../../tools/agd/lib/docs.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { verifyProject } from "../../tools/agd/lib/verify.mjs";

const RULES = {
  python_roots: ["src", "."],
  rules: [
    { id: "AR-1", adr: "ADR-0001", description: "Core is pure", from: ["src/core/**", "web/core/**", "internal/core/**"], forbid_paths: ["src/adapters/**", "web/adapters/**", "internal/adapters/**"], forbid_modules: ["sqlalchemy*", "axios", "com.acme.adapters*"] },
  ],
};

test("import extraction per language", () => {
  const py = extractImports("import os, sys as s\nfrom sqlalchemy.orm import Session\nfrom ..adapters import db  # comment\nfrom . import util\n", "python");
  assert.deepEqual(py.map((i) => `${i.kind}:${i.spec}@${i.line}`), ["module:os@1", "module:sys@1", "module:sqlalchemy.orm@2", "relative:..adapters@3", "relative:..adapters.db@3", "relative:.@4", "relative:.util@4"]);
  const ts = extractImports('import { a } from "../adapters/db";\nimport type T from \'./t\';\nconst x = require("axios");\nexport * from "./y";\nimport {\n  b,\n} from "lodash";\n', "js");
  assert.deepEqual(ts.map((i) => i.spec).sort(), ["../adapters/db", "./t", "./y", "axios", "lodash"]);
  const go = extractImports('import "fmt"\nimport (\n  "example.com/soc/internal/adapters/pg"\n  db "database/sql"\n)\n', "go");
  assert.deepEqual(go.map((i) => i.spec), ["fmt", "example.com/soc/internal/adapters/pg", "database/sql"]);
  assert.deepEqual(extractImports("import com.acme.adapters.Repo;\nimport static java.util.List.of;\n", "jvm").map((i) => i.spec), ["com.acme.adapters.Repo", "java.util.List.of"]);
  assert.deepEqual(extractImports("using System;\nusing Acme.Adapters.Db;\n", "csharp").map((i) => i.spec), ["System", "Acme.Adapters.Db"]);
});

test("rule violations: paths (absolute, relative, Go module) and third-party modules", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "agd-arch-"));
  writeFileSync(path.join(root, "go.mod"), "module example.com/soc\n\ngo 1.22\n");
  const v = (file, content) => checkContent(root, RULES, file, content).map((x) => x.reason);
  assert.equal(v("src/core/triage.py", "from src.adapters.db import Repo\n").length, 1);
  assert.equal(v("src/core/triage.py", "from adapters.db import Repo\n").length, 1, "python root 'src' resolves bare package imports");
  assert.equal(v("src/core/triage.py", "from ..adapters import db\n").length, 1, "relative import climbing into adapters");
  assert.match(v("src/core/triage.py", "import sqlalchemy\n")[0], /module "sqlalchemy"/);
  assert.deepEqual(v("src/core/triage.py", "from .ports import AlertRepository\nimport typing\n"), []);
  assert.deepEqual(v("src/adapters/db.py", "import sqlalchemy\n"), [], "rules apply only to their 'from' paths");
  assert.equal(v("web/core/a.ts", 'import { db } from "../adapters/db";\n').length, 1);
  assert.equal(v("web/core/a.ts", 'import axios from "axios";\n').length, 1);
  assert.deepEqual(v("web/core/a.ts", 'import { Port } from "./ports";\n'), []);
  assert.equal(v("internal/core/a.go", 'import "example.com/soc/internal/adapters/pg"\n').length, 1);
  assert.equal(v("src/core/A.java", "import com.acme.adapters.Repo;\n").length, 1);
  assert.deepEqual(v("README.md", "import sqlalchemy"), [], "non-code files are ignored");
});

test("verify validates the rules and reports violations in the repository", () => {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-arch-")), "p");
  initProject(root, { bmad: false });
  const gov = loadGovernance(root);
  writeFileSync(path.join(root, "docs/architecture/rules.json"), JSON.stringify({ rules: [{ ...RULES.rules[0], adr: "ADR-0001" }, { id: "AR-2", adr: "ADR-0099", from: ["x/**"], forbid_paths: ["y/**"] }, { id: "AR-2", from: [], forbid_paths: [] }] }));
  const problems = validateRules(loadRules(root, gov), buildIndex(root, gov));
  assert.ok(problems.some((p) => /ADR-0099/.test(p)));
  assert.ok(problems.some((p) => /Duplicate architecture rule AR-2/.test(p)));
  assert.ok(problems.some((p) => /forbids nothing/.test(p)));

  writeFileSync(path.join(root, "docs/architecture/rules.json"), JSON.stringify({ rules: [RULES.rules[0]] }));
  mkdirSync(path.join(root, "src/core"), { recursive: true });
  writeFileSync(path.join(root, "src/core/triage.py"), "from src.adapters.db import Repo\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "-A"], { cwd: root });
  const { violations } = checkFiles(root, gov);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].line, 1);
  const { report } = verifyProject(root, gov);
  assert.ok(report.errors.some((e) => e.code === "ARCHITECTURE_VIOLATION" && /ADR-0001/.test(e.message)));
});

test("validateRules: an except that covers every from pattern is an error (the rule can never fire)", () => {
  const index = { items: new Map() };
  const base = { from: ["src/core/**", "web/core/**"], forbid_paths: ["src/adapters/**"] };
  const problems = (rules) => validateRules({ file: "docs/architecture/rules.json", rules }, index);
  assert.ok(problems([{ id: "AR-1", ...base, except: ["web/core/**", "src/core/**"] }]).some((p) => /AR-1.*can never fire/.test(p)), "identical patterns");
  assert.ok(problems([{ id: "AR-2", ...base, except: ["**"] }]).some((p) => /AR-2.*can never fire/.test(p)), "catch-all");
  assert.ok(problems([{ id: "AR-3", ...base, except: ["src/**", "web/**"] }]).some((p) => /AR-3.*can never fire/.test(p)), "a wider prefix");
  assert.deepEqual(problems([{ id: "AR-4", ...base, except: ["src/core/**", "src/core/legacy.py"] }]), [], "a partial exception is fine");
  assert.deepEqual(problems([{ id: "AR-5", ...base }]), []);
});
