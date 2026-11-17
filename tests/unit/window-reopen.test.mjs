// Closing a design window without approving and reopening it for the same change request keeps its edits;
// a human-only agd command stays denied even with the shell guard switched off.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_GOVERNANCE, loadGovernance } from "../../tools/agd/lib/config.mjs";
import { approveChange, closeDesignWindow, createChange, designWindow, openDesignWindow } from "../../tools/agd/lib/changes.mjs";
import { evaluateShell } from "../../tools/agd/lib/policy.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";

const RULES = "docs/product/business-rules.md";
const RULE = "\n## BR-1: A task title is required\n- Status: accepted\n\nRationale: titles identify tasks.\n";

function project() {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-reopen-")), "repo");
  initProject(root, { name: "reopen", owners: ["@owner"] });
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Tester");
  git("config", "user.email", "t@example.com");
  git("add", "-A");
  git("commit", "-qm", "init");
  return { root, gov: loadGovernance(root) };
}

const newChange = (root, gov) =>
  createChange(root, gov, {
    title: "Task titles",
    type: "feature",
    introduces: ["BR-1"],
    scope: ["src/**"],
    acceptance: [{ ids: ["BR-1"], text: "A task without a title is rejected." }],
  });

test("a window closed without approval and reopened for the same change request still accepts its edits", () => {
  const { root, gov } = project();
  const cr = newChange(root, gov);
  openDesignWindow(root, gov, cr.id, { by: "Tester" });
  appendFileSync(path.join(root, RULES), RULE);
  closeDesignWindow(root, { suspend: true });
  assert.equal(designWindow(root), null, "the window is closed");

  openDesignWindow(root, gov, cr.id, { by: "Tester" });
  const approved = approveChange(root, gov, cr.id, { by: "Tester" });
  assert.deepEqual(approved.digest.files, [RULES], "the edit made before the window was closed is accepted");
});

test("a window that is discarded (not suspended) starts from a fresh snapshot", () => {
  const { root, gov } = project();
  const cr = newChange(root, gov);
  openDesignWindow(root, gov, cr.id, { by: "Tester" });
  closeDesignWindow(root);
  const reopened = openDesignWindow(root, gov, cr.id, { by: "Tester" });
  assert.deepEqual(reopened.files, []);
});

test("switching the shell guard off never allows a human-only agd command", () => {
  const gov = { ...DEFAULT_GOVERNANCE, runtime: { ...DEFAULT_GOVERNANCE.runtime, shell_guard: false } };
  const agent = { agent: "gentle-ai-worker" };
  assert.equal(evaluateShell(gov, "agd change approve CR-0001", agent).effect, "deny");
  assert.equal(evaluateShell(gov, 'bash -c "agd upgrade --force"', agent).effect, "deny");
  assert.equal(evaluateShell(gov, "echo x > docs/product/a.md", agent).effect, null, "path protection is what the switch turns off");
  assert.equal(evaluateShell(gov, "agd status", agent).effect, null);
});
