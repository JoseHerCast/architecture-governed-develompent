#!/usr/bin/env node
// Launcher of the host test (`npm run test:host`), the same on Linux, macOS and Windows.
// It sets AGD_HOST_TEST=1 and, unless AGD_OPENCODE_BIN names one, finds the OpenCode executable to test.
// On Windows the `opencode` on PATH is npm's shim (opencode.cmd), which cannot be spawned directly:
// the real executable is node_modules/@opencode/cli/bin/opencode.exe under the global npm root.
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXE = path.join("@opencode", "cli", "bin", "opencode.exe");

const lines = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", shell: process.platform === "win32", stdio: ["ignore", "pipe", "ignore"] });
  return r.status === 0 ? r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
};
const npmGlobalRoot = () => lines("npm", ["root", "-g"])[0] ?? null;
const opencodeOnPath = () => lines("where", ["opencode"]);

/**
 * The OpenCode binary the host test runs: `{ bin, source }`, or `{ bin: null, tried }` when Windows has no
 * executable in any known place. Order: AGD_OPENCODE_BIN, then (Windows only) the global npm root and the
 * node_modules next to each `opencode` found on PATH; other platforms spawn `opencode` from PATH.
 */
export function resolveOpencodeBin({ env = process.env, platform = process.platform, npmRoot = npmGlobalRoot, onPath = opencodeOnPath, exists = existsSync } = {}) {
  if (env.AGD_OPENCODE_BIN) return { bin: env.AGD_OPENCODE_BIN, source: "AGD_OPENCODE_BIN" };
  if (platform !== "win32") return { bin: "opencode", source: "PATH" };
  const candidates = [];
  const root = npmRoot();
  if (root) candidates.push({ bin: path.join(root, EXE), source: "global npm root" });
  for (const shim of onPath()) candidates.push({ bin: path.join(path.dirname(shim), "node_modules", EXE), source: "next to opencode on PATH" });
  return candidates.find((c) => exists(c.bin)) ?? { bin: null, tried: [...new Set(candidates.map((c) => c.bin))] };
}

function main() {
  const found = resolveOpencodeBin();
  if (!found.bin) {
    console.error(`Host test: no OpenCode executable found. Looked for:\n${found.tried.map((f) => `  ${f}`).join("\n") || "  (npm and opencode are not on PATH)"}\nInstall OpenCode ("agd install") or set AGD_OPENCODE_BIN to the path of opencode.exe.`);
    process.exit(1);
  }
  console.log(`Host test: OpenCode binary ${found.bin} (${found.source})`);
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const r = spawnSync(process.execPath, ["--test", ...process.argv.slice(2), "tests/host/*.test.mjs"], {
    cwd: repo,
    stdio: "inherit",
    env: { ...process.env, AGD_HOST_TEST: "1", AGD_OPENCODE_BIN: found.bin },
  });
  process.exit(r.status ?? 1);
}

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
if (process.argv[1] && real(process.argv[1]).toLowerCase() === real(fileURLToPath(import.meta.url)).toLowerCase()) main();
