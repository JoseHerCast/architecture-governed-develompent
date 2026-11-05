import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

test("Gentle AI setup keeps the existing components without GGA", () => {
  const lock = JSON.parse(readFileSync(new URL("../../stack.lock.json", import.meta.url)));
  const args = lock.components["gentle-ai"].setup_args;
  assert.deepEqual(args.slice(0, 3), ["install", "--agent", "opencode"]);
  const components = args[args.indexOf("--components") + 1]?.split(",");
  assert.deepEqual(components, ["claude-theme", "context7", "persona", "engram", "opencode-gentle-logo", "permissions", "skills"]);
  assert.equal(components.includes("gga"), false);
});
