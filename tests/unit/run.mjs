#!/usr/bin/env node
// Launcher of the unit tests (`npm test`), the same on Linux, macOS and Windows.
// The tests create their throwaway projects with mkdtempSync(os.tmpdir()) and never remove them. This launcher gives
// the run one fresh temp root (TEMP, TMP and TMPDIR point to it, so os.tmpdir() returns it in every test process)
// and removes that root when the run ends, whatever its result. Extra arguments are passed to `node --test`.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const root = mkdtempSync(path.join(os.tmpdir(), "agd-tests-"));

const cleanup = () => {
  try {
    // Windows may still hold a handle for a moment after a child exits (EBUSY, EPERM): retry before giving up.
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (error) {
    console.error(`Unit tests: could not remove the temp root ${root}: ${error.message}`);
  }
};

const child = spawn(process.execPath, ["--test", ...process.argv.slice(2), "tests/unit/*.test.mjs"], {
  cwd: repo,
  stdio: "inherit",
  env: { ...process.env, TEMP: root, TMP: root, TMPDIR: root },
});
// Ctrl+C reaches the child too (same console): wait for it to stop, then clean up.
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("error", (error) => {
  console.error(`Unit tests: could not start node --test: ${error.message}`);
  cleanup();
  process.exit(1);
});
child.on("exit", (code, signal) => {
  cleanup();
  process.exit(code ?? (signal ? 1 : 0));
});
