import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("Gentle AI setup installs the full-gentleman components except GGA", () => {
  const lock = JSON.parse(readFileSync(new URL("../../stack.lock.json", import.meta.url), "utf8"));
  const args = lock.components["gentle-ai"].setup_args;
  assert.deepEqual(args.slice(0, 3), ["install", "--agent", "opencode"]);
  assert.ok(!args.includes("--preset"), "presets would bring GGA back");
  const components = args[args.indexOf("--components") + 1].split(",");
  assert.deepEqual(components, ["claude-theme", "context7", "persona", "engram", "opencode-gentle-logo", "permissions", "skills"]);
  assert.ok(!components.includes("gga"));
});
