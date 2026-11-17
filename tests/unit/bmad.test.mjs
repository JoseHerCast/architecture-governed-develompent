import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BMAD_DEFAULTS, bmadInstallArgs, bmadStatus, importBmad, pruneBmad, writeBmadOverrides } from "../../tools/agd/lib/bmad.mjs";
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

test("BMAD writes the baseline in docs/design with fixed locations, via durable overrides", () => {
  const { root, gov } = project();
  const args = bmadInstallArgs(root, gov, { version: "6.12.4", action: "update" });
  assert.ok(args.includes("bmad-method@6.12.4"));
  assert.deepEqual(args.slice(args.indexOf("--tools"), args.indexOf("--tools") + 2), ["--tools", "opencode"]);
  assert.deepEqual(args.slice(-2), ["--action", "update"]);
  assert.ok(!gov.bmad.excluded_skills.includes("bmad-create-epics-and-stories"), "stories are design artifacts");

  mkdirSync(path.join(root, "_bmad/custom"), { recursive: true });
  writeFileSync(path.join(root, "_bmad/custom/config.toml"), "# Team overrides\n[agents.bmad-agent-pm]\ndescription = \"Short PRDs\"\n");
  const changed = writeBmadOverrides(root, gov);
  assert.ok(changed.includes("_bmad/custom/config.toml") && changed.includes("_bmad/custom/bmad-prd.toml"));
  const central = readFileSync(path.join(root, "_bmad/custom/config.toml"), "utf8");
  assert.match(central, /planning_artifacts = "\{project-root\}\/docs\/design"/);
  assert.match(central, /communication_language = "Spanish"/);
  assert.match(central, /\[agents\.bmad-agent-pm\]/, "user overrides outside the agd block are kept");
  const prd = readFileSync(path.join(root, "_bmad/custom/bmad-prd.toml"), "utf8");
  assert.match(prd, /prd_output_path = "\{planning_artifacts\}"/);
  assert.match(prd, /run_folder_pattern = "prd"/, "no dated run folders");
  assert.match(prd, /engineering-policy\.md/);
  assert.deepEqual(writeBmadOverrides(root, gov), [], "idempotent");
  assert.ok(existsSync(path.join(root, "docs/design")));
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

test("BMAD workflows are told where agd expects each document, which IDs it registers and how a workflow ends", () => {
  const { root, gov } = project();
  writeBmadOverrides(root, gov);
  for (const skill of ["bmad-prd", "bmad-architecture", "bmad-create-epics-and-stories"]) {
    const text = readFileSync(path.join(root, `_bmad/custom/${skill}.toml`), "utf8");
    const facts = /persistent_facts = \[\n([\s\S]*?)\n\]/.exec(text)[1].split("\n").map((l) => JSON.parse(l.trim().replace(/,$/, "")));
    const all = facts.join("\n");
    for (const location of ["docs/design/brief/", "docs/design/prd/prd.md", "docs/design/ux/", "docs/design/architecture/", "docs/design/epics.md", "docs/product/business-rules.md"]) {
      assert.ok(all.includes(location), `${skill}: names ${location}`);
    }
    for (const kind of ["FR-N", "BR-N", "NFR-N", "CT-N", "UJ-N", "AD-N", "ADR-NNNN"]) assert.ok(all.includes(kind), `${skill}: registers ${kind}`);
    assert.match(all, /FR-1, not FR-001/);
    assert.match(all, /`Story N\.M`[^\n]*FR/, "stories keep their numbering and cite FR IDs");
    assert.match(all, /agd\.mjs verify/);
    assert.match(all, /!agd change digest CR-XXXX/);
    assert.match(all, /!agd change approve CR-XXXX/);
    assert.match(all, /never[^\n]*"ready for development"/i);
    assert.match(all, /bmad-help/);
  }
});
