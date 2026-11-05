import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BMAD_DEFAULTS, bmadInstallArgs, bmadStatus, importBmad, pruneBmad } from "../../tools/agd/lib/bmad.mjs";
import { createChange } from "../../tools/agd/lib/changes.mjs";
import { loadGovernance } from "../../tools/agd/lib/config.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { listProjects, liveProjects, registerProject } from "../../tools/agd/lib/registry.mjs";
import { verifyProject } from "../../tools/agd/lib/verify.mjs";

function project() {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-bmad-")), "p");
  initProject(root, { name: "b" });
  return { root, gov: loadGovernance(root) };
}

function fakeBmadInstall(root, version = "6.12.4") {
  mkdirSync(path.join(root, "_bmad/_config"), { recursive: true });
  writeFileSync(path.join(root, "_bmad/_config/manifest.yaml"), `installation:\n  version: ${version}\n  installDate: x\n`);
  for (const s of ["bmad-prd", "bmad-architecture", "bmad-agent-dev", "bmad-build", "bmad-sprint-planning"]) {
    mkdirSync(path.join(root, ".agents/skills", s), { recursive: true });
    writeFileSync(path.join(root, ".agents/skills", s, "SKILL.md"), `---\nname: ${s}\n---\n`);
    mkdirSync(path.join(root, ".opencode/commands"), { recursive: true });
    writeFileSync(path.join(root, ".opencode/commands", `${s}.md`), "cmd");
  }
}

test("init seeds BMAD config and ignores its working output", () => {
  const { root, gov } = project();
  assert.deepEqual(gov.bmad.excluded_skills, BMAD_DEFAULTS.excluded_skills);
  assert.match(readFileSync(path.join(root, ".gitignore"), "utf8"), /^_bmad-output\/$/m);
  assert.ok(gov.historical_paths.includes("_bmad-output/**"));
});

test("install arguments keep BMAD output out of the normative docs/", () => {
  const { root, gov } = project();
  const args = bmadInstallArgs(root, gov, { version: "6.12.4", action: "update" });
  assert.ok(args.includes("bmad-method@6.12.4"));
  assert.ok(args.includes("bmm.project_knowledge=_bmad-output/project-knowledge"));
  assert.deepEqual(args.slice(args.indexOf("--tools"), args.indexOf("--tools") + 2), ["--tools", "opencode"]);
  assert.deepEqual(args.slice(-2), ["--action", "update"]);
});

test("prune removes implementation-phase skills and commands only", () => {
  const { root, gov } = project();
  fakeBmadInstall(root);
  const removed = pruneBmad(root, gov);
  assert.deepEqual(removed.filter((r) => !r.endsWith(".md")).sort(), [".agents/skills/bmad-agent-dev", ".agents/skills/bmad-build", ".agents/skills/bmad-sprint-planning"]);
  const st = bmadStatus(root);
  assert.equal(st.version, "6.12.4");
  assert.deepEqual(st.skills, [".agents/skills/bmad-architecture", ".agents/skills/bmad-prd"]);
  assert.ok(existsSync(path.join(root, ".opencode/commands/bmad-prd.md")));
  assert.ok(!existsSync(path.join(root, ".opencode/commands/bmad-build.md")));
  assert.deepEqual(pruneBmad(root, gov), [], "idempotent");
});

test("import freezes BMAD artifacts into a proposed change request as evidence", () => {
  const { root, gov } = project();
  fakeBmadInstall(root);
  mkdirSync(path.join(root, "_bmad-output/planning-artifacts"), { recursive: true });
  writeFileSync(path.join(root, "_bmad-output/planning-artifacts/prd.md"), "# PRD\n## FR-001 is mentioned but this is not the baseline\n");
  const cr = createChange(root, gov, { title: "Initial baseline", type: "structural" });
  const r = importBmad(root, gov, cr.id);
  assert.deepEqual(r.files, ["planning-artifacts/prd.md"]);
  const manifest = JSON.parse(readFileSync(path.join(root, r.dest, "manifest.json"), "utf8"));
  assert.equal(manifest.bmad_version, "6.12.4");
  assert.equal(manifest.files[0].sha256.length, 64);
  const { report } = verifyProject(root, gov);
  assert.deepEqual(report.errors, [], "inputs are evidence, not drafts or baseline");
  assert.throws(() => importBmad(root, gov, cr.id, { from: "nowhere" }), /No BMAD artifacts/);
});

test("project registry", () => {
  process.env.AGD_HOME = mkdtempSync(path.join(os.tmpdir(), "agd-reg-"));
  const { root } = project();
  registerProject(root);
  registerProject(root);
  registerProject(path.join(root, "..", "gone"));
  assert.equal(listProjects().length, 2);
  assert.deepEqual(liveProjects(), [path.resolve(root)]);
  delete process.env.AGD_HOME;
});
