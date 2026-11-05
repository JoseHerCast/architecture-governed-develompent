// Reproducible installation and diagnosis of the pinned stack (stack.lock.json).
// One implementation for Linux, macOS and Windows; bootstrap scripts only ensure Node exists.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgdError, compareSemver, ensureDir, execPortable, fileSha256, parseJsonc, spawnPortable } from "./util.mjs";

const IS_WIN = process.platform === "win32";

export function loadStack(file) {
  return parseJsonc(readFileSync(file, "utf8"), file);
}

export function platform() {
  const osName = { darwin: "darwin", linux: "linux", win32: "windows" }[process.platform];
  const arch = { x64: "amd64", arm64: "arm64" }[process.arch];
  if (!osName || !arch) throw new AgdError(`Unsupported platform ${process.platform}/${process.arch}`);
  return { os: osName, arch, ext: osName === "windows" ? "zip" : "tar.gz", key: `${osName}_${arch}` };
}

export function defaultBinDir() {
  if (process.env.AGD_BIN_DIR) return process.env.AGD_BIN_DIR;
  if (IS_WIN) return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "Programs", "agd", "bin");
  return path.join(os.homedir(), ".local", "bin");
}

function run(cmd, args, { cwd, timeout = 600000, capture = true } = {}) {
  const res = spawnPortable(cmd, args, { cwd, encoding: "utf8", timeout, stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit" });
  return { ok: res.status === 0, status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "", error: res.error };
}

export function which(cmd) {
  const res = IS_WIN ? run("where", [cmd]) : run("sh", ["-c", `command -v ${cmd}`]);
  return res.ok ? res.stdout.split(/\r?\n/)[0].trim() : null;
}

export function probe(component) {
  if (!component.command) return { found: false };
  const location = which(component.command);
  if (!location) return { found: false };
  const res = run(component.command, component.version_args ?? ["--version"], { timeout: 20000 });
  const text = `${res.stdout}\n${res.stderr}`;
  const m = new RegExp(component.version_pattern ?? "(\\d+\\.\\d+\\.\\d+)").exec(text);
  return { found: true, path: location, version: m ? m[1] : null, raw: text.trim().split("\n")[0] };
}

function nodeVersion() {
  return process.versions.node;
}

function gitVersion() {
  const r = run("git", ["--version"]);
  return r.ok ? /(\d+\.\d+\.\d+)/.exec(r.stdout)?.[1] ?? null : null;
}

function goVersion() {
  const r = run("go", ["version"]);
  return r.ok ? /go(\d+\.\d+(?:\.\d+)?)/.exec(r.stdout)?.[1] ?? null : null;
}

/** OpenCode's global config directory as reported by `opencode debug paths`. */
export function opencodeConfigDir() {
  const r = run("opencode", ["debug", "paths"], { timeout: 60000 });
  const line = r.stdout.split(/\r?\n/).find((l) => /^config\s/.test(l));
  if (line) return line.replace(/^config\s+/, "").trim();
  const base = process.env.XDG_CONFIG_HOME ?? (IS_WIN ? path.join(os.homedir(), ".config") : path.join(os.homedir(), ".config"));
  return path.join(base, "opencode");
}

function installedPackageVersion(dir, pkg) {
  const file = path.join(dir, "node_modules", ...pkg.split("/"), "package.json");
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")).version;
  } catch {
    return null;
  }
}

function download(url, dest) {
  if (which("curl")) {
    const r = run("curl", ["-fsSL", "--retry", "3", "-o", dest, url], { timeout: 600000 });
    if (!r.ok) throw new AgdError(`Download failed: ${url}\n${r.stderr}`);
    return;
  }
  throw new AgdError(`curl is required to download ${url}`);
}

function findFile(dir, name) {
  for (const e of readdirSync(dir)) {
    const full = path.join(dir, e);
    if (statSync(full).isDirectory()) {
      const hit = findFile(full, name);
      if (hit) return hit;
    } else if (e === name) return full;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

/** Build the list of steps needed to reach the pinned stack. Pure apart from probing. */
export function planInstall(stack, { components, binDir = defaultBinDir(), setupGentle = false, method = "auto" } = {}) {
  const plat = platform();
  const wanted = components ?? ["opencode", "opencode-plugin-sdk", "engram", "gentle-ai"];
  const steps = [];
  const problems = [];

  const node = nodeVersion();
  if (compareSemver(node, stack.components.node.min) < 0) problems.push(`Node ${node} < ${stack.components.node.min}`);
  const gitV = gitVersion();
  if (!gitV) problems.push("git is not installed");
  else if (compareSemver(gitV, stack.components.git.min) < 0) problems.push(`git ${gitV} < ${stack.components.git.min}`);

  for (const name of wanted) {
    const c = stack.components[name];
    if (!c) throw new AgdError(`Unknown component "${name}" in stack.lock.json`);
    if (c.kind === "npm-global") {
      const p = probe(c);
      if (p.found && p.version === c.version) steps.push({ name, action: "ok", detail: `${c.package}@${p.version}` });
      else steps.push({ name, action: "npm-global", detail: `npm install -g ${c.package}@${c.version}${p.found ? ` (found ${p.version ?? "unknown"} at ${p.path})` : ""}`, component: c });
      if (name === "opencode") {
        const v1 = run("npm", ["ls", "-g", "--depth=0", "opencode-ai"]);
        if (v1.ok && /opencode-ai@/.test(v1.stdout)) problems.push('OpenCode V1 ("opencode-ai") is installed globally and also provides "opencode". Remove it: npm uninstall -g opencode-ai');
      }
    } else if (c.kind === "npm-opencode-config") {
      const current = which("opencode") ? installedPackageVersion(opencodeConfigDir(), c.package) : null;
      if (current === c.version) {
        steps.push({ name, action: "ok", detail: `${c.package}@${current}` });
        continue;
      }
      steps.push({ name, action: "npm-config", detail: `npm install --save-exact ${c.package}@${c.version} (in the OpenCode config directory)`, component: c });
    } else if (c.kind === "github-release") {
      const p = probe(c);
      if (p.found && p.version === c.version) {
        steps.push({ name, action: "ok", detail: `${name} ${p.version} (${p.path})` });
        continue;
      }
      const hasBinary = Boolean(c.sha256?.[plat.key]);
      const useGo = method === "go" || (!hasBinary && method === "auto");
      if (useGo) {
        const go = goVersion();
        if (!go) problems.push(`${name}: no release binary for ${plat.key}; install Go >= ${c.go_min} and re-run`);
        else if (compareSemver(go, c.go_min) < 0) problems.push(`${name}: Go ${go} < ${c.go_min} required for go install`);
        steps.push({ name, action: "go-install", detail: `go install ${c.go_module}@v${c.version}`, component: c });
      } else if (!hasBinary) {
        problems.push(`${name}: no pinned checksum for ${plat.key}`);
      } else {
        const asset = c.asset.replace("{version}", c.version).replace("{os}", plat.os).replace("{arch}", plat.arch).replace("{ext}", plat.ext);
        steps.push({
          name,
          action: "release",
          detail: `${asset} → ${binDir}${p.found ? ` (replacing ${p.version ?? "unknown"} at ${p.path})` : ""}`,
          component: c,
          url: `https://github.com/${c.repo}/releases/download/v${c.version}/${asset}`,
          sha256: c.sha256[plat.key],
          binDir,
        });
      }
    } else if (c.kind === "npx-project") {
      steps.push({ name, action: "info", detail: `${c.package}@${c.version} is installed per project (agd init / agd bmad install)` });
    } else if (c.kind === "opencode-plugin-optional") {
      steps.push({ name, action: "info", detail: `optional: ${c.package}@${c.version} — see docs` });
    }
  }
  if (setupGentle) {
    const g = stack.components["gentle-ai"];
    steps.push({ name: "gentle-ai-setup", action: "gentle-setup", detail: `gentle-ai ${g.setup_args.join(" ")} (dry-run first)`, component: g });
  }
  const pathDirs = (process.env.PATH ?? "").split(path.delimiter).map((d) => path.resolve(d));
  const binOnPath = pathDirs.includes(path.resolve(binDir));
  return { platform: plat, steps, problems, binDir, binOnPath };
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

/**
 * Replace an executable that may be running (e.g. the Engram MCP server).
 * POSIX: write next to it and rename over it; the running process keeps the old inode.
 * Windows: a running .exe cannot be overwritten but can be renamed aside.
 */
export function replaceBinary(src, dest) {
  const staged = `${dest}.agd-new`;
  copyFileSync(src, staged);
  if (!IS_WIN) chmodSync(staged, 0o755);
  if (IS_WIN && existsSync(dest)) {
    const aside = `${dest}.old-${Date.now()}`;
    renameSync(dest, aside);
    try {
      rmSync(aside, { force: true });
    } catch {
      // still running: removed on a later install
    }
  }
  renameSync(staged, dest);
}

function installRelease(step, log) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "agd-"));
  try {
    const archive = path.join(tmp, path.basename(new URL(step.url).pathname));
    log(`  downloading ${step.url}`);
    download(step.url, archive);
    const actual = fileSha256(archive);
    if (actual !== step.sha256) throw new AgdError(`Checksum mismatch for ${archive}: expected ${step.sha256}, got ${actual}. Refusing to install.`, { code: "CHECKSUM" });
    log(`  sha256 verified`);
    const out = path.join(tmp, "x");
    ensureDir(out);
    const r = run("tar", ["-xf", archive, "-C", out]);
    if (!r.ok) throw new AgdError(`Could not extract ${archive}: ${r.stderr}`);
    const exe = step.component.command + (IS_WIN ? ".exe" : "");
    const found = findFile(out, exe);
    if (!found) throw new AgdError(`${exe} not found inside ${archive}`);
    ensureDir(step.binDir);
    const dest = path.join(step.binDir, exe);
    replaceBinary(found, dest);
    log(`  installed ${dest}`);
    if (step.component.command === "engram") log("  note: a running `engram serve` keeps the old version until it restarts (restart OpenCode or the Engram server)");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function installSdk(step, log) {
  const dir = opencodeConfigDir();
  ensureDir(dir);
  const current = installedPackageVersion(dir, step.component.package);
  if (current === step.component.version) {
    log(`  ${step.component.package}@${current} already installed in ${dir}`);
    return;
  }
  if (!existsSync(path.join(dir, "package.json"))) writeFileSync(path.join(dir, "package.json"), '{\n  "private": true,\n  "type": "module"\n}\n');
  const args = ["install", "--save-exact", `${step.component.package}@${step.component.version}`];
  // Per Gentle AI's compatibility notes: with the V1 SDK present, npm needs --force (never --legacy-peer-deps).
  if (installedPackageVersion(dir, "@opencode-ai/plugin")) args.push("--force");
  log(`  npm ${args.join(" ")}  (cwd ${dir})`);
  const r = run("npm", args, { cwd: dir, capture: false });
  if (!r.ok) throw new AgdError(`npm install failed in ${dir}`);
}

/** Run the plan. Returns the names of the steps that actually changed something. */
export function executeInstall(plan, { dryRun = false, log = console.log } = {}) {
  const executed = [];
  for (const step of plan.steps) {
    const label = `${step.name}: ${step.detail}`;
    if (step.action === "ok" || step.action === "info") {
      log(`✓ ${label}`);
      continue;
    }
    if (dryRun) {
      log(`• would run ${label}`);
      continue;
    }
    log(`→ ${label}`);
    if (step.action === "npm-global") {
      const r = run("npm", ["install", "-g", `${step.component.package}@${step.component.version}`], { capture: false });
      if (!r.ok) throw new AgdError(`npm install -g ${step.component.package} failed (on Linux/macOS you may need a user-owned npm prefix: npm config set prefix ~/.local)`);
    } else if (step.action === "npm-config") {
      installSdk(step, log);
    } else if (step.action === "release") {
      installRelease(step, log);
    } else if (step.action === "go-install") {
      const r = run("go", ["install", `${step.component.go_module}@v${step.component.version}`], { capture: false });
      if (!r.ok) throw new AgdError(`go install ${step.component.go_module} failed`);
    } else if (step.action === "gentle-setup") {
      const args = step.component.setup_args;
      log(`  gentle-ai ${[...args, "--dry-run"].join(" ")}`);
      const dry = run("gentle-ai", [...args, "--dry-run"], { capture: false });
      if (!dry.ok) throw new AgdError("gentle-ai dry-run failed; nothing was changed");
      const r = run("gentle-ai", args, { capture: false });
      if (!r.ok) throw new AgdError("gentle-ai install failed (see its output; `gentle-ai doctor` helps)");
    }
    executed.push(step.name);
  }
  return executed;
}

// ---------------------------------------------------------------------------
// Doctor
// ---------------------------------------------------------------------------

export function doctorStack(stack) {
  const checks = [];
  const add = (status, name, message) => checks.push({ status, name, message });
  const node = nodeVersion();
  add(compareSemver(node, stack.components.node.min) >= 0 ? "pass" : "fail", "node", `Node ${node} (min ${stack.components.node.min})`);
  const gitV = gitVersion();
  add(gitV && compareSemver(gitV, stack.components.git.min) >= 0 ? "pass" : "fail", "git", gitV ? `git ${gitV}` : "git not found");
  for (const name of ["opencode", "engram", "gentle-ai"]) {
    const c = stack.components[name];
    const p = probe(c);
    if (!p.found) add("fail", name, `${c.command} not on PATH (pinned ${c.version})`);
    else if (p.version !== c.version) add("warn", name, `${p.version ?? p.raw} at ${p.path}; pinned ${c.version}`);
    else add("pass", name, `${p.version} at ${p.path}`);
  }
  if (which("opencode")) {
    const dir = opencodeConfigDir();
    const sdk = installedPackageVersion(dir, "@opencode/plugin");
    const pinned = stack.components["opencode-plugin-sdk"].version;
    if (!sdk) add("fail", "opencode-plugin-sdk", `@opencode/plugin missing in ${dir} (Gentle AI needs it): agd install`);
    else if (compareSemver(sdk, "2.0.4") < 0) add("fail", "opencode-plugin-sdk", `@opencode/plugin ${sdk} < 2.0.4 in ${dir}`);
    else add(sdk === pinned ? "pass" : "warn", "opencode-plugin-sdk", `@opencode/plugin ${sdk} in ${dir}${sdk === pinned ? "" : ` (pinned ${pinned})`}`);
  }
  if (which("opencode")) {
    const dir = opencodeConfigDir();
    const files = ["cli.json", "tui.json"].map((f) => path.join(dir, f)).filter((f) => existsSync(f));
    const registered = files.some((f) => /agd-models/.test(readFileSync(f, "utf8")));
    // Engram's MCP registration stores an absolute path chosen at install time; it goes stale when Engram moves.
    for (const name of ["opencode.json", "opencode.jsonc"]) {
      const f = path.join(dir, name);
      if (!existsSync(f)) continue;
      let cmd;
      try {
        const cfg = parseJsonc(readFileSync(f, "utf8"), f);
        const entry = cfg.mcp?.engram ?? cfg.mcp?.servers?.engram;
        cmd = [entry?.command ?? []].flat()[0];
      } catch {
        continue;
      }
      if (!cmd) continue;
      const active = which("engram");
      if (path.isAbsolute(cmd) && !existsSync(cmd)) add("fail", "engram-mcp", `${f} runs ${cmd}, which no longer exists. Re-register: gentle-ai install --agent opencode --components engram`);
      else if (path.isAbsolute(cmd) && active && path.resolve(cmd).toLowerCase() !== path.resolve(active).toLowerCase()) add("warn", "engram-mcp", `OpenCode runs ${cmd} but PATH resolves ${active}. Re-register: gentle-ai install --agent opencode --components engram`);
      else add("pass", "engram-mcp", `OpenCode's Engram MCP runs ${cmd}`);
    }
    add(registered ? "pass" : "warn", "tui-plugin", registered ? "agd-models registered (/modelos in OpenCode)" : "agd-models TUI plugin not registered: run agd install");
  }
  const bin = defaultBinDir();
  const onPath = (process.env.PATH ?? "").split(path.delimiter).map((d) => path.resolve(d)).includes(path.resolve(bin));
  add(onPath ? "pass" : "warn", "bin-dir", onPath ? `${bin} is on PATH` : `${bin} is not on PATH (add it to your shell profile)`);
  return checks;
}

/** Put an `agd` launcher next to the installed binaries so `!agd …` works in OpenCode's shell mode. */
export function writeLauncher(binDir, harness) {
  ensureDir(binDir);
  const cli = path.join(harness, "tools", "agd", "agd.mjs");
  if (IS_WIN) {
    const file = path.join(binDir, "agd.cmd");
    writeFileSync(file, `@echo off\r\nnode "${cli}" %*\r\n`);
    return file;
  }
  const file = path.join(binDir, "agd");
  writeFileSync(file, `#!/usr/bin/env sh\n# agd launcher written by agd install (harness: ${harness})\nexec node "${cli}" "$@"\n`);
  chmodSync(file, 0o755);
  return file;
}

/**
 * Register a local TUI plugin directory in OpenCode's CLI/TUI config. OpenCode 2.x reads cli.json (`plugins`)
 * and migrates a legacy tui.json (`plugin`) into it on first start, so: update cli.json when it exists,
 * otherwise update tui.json when it exists (the migration carries it), otherwise create cli.json.
 */
export function registerTuiPlugin(dir, configDir = opencodeConfigDir()) {
  const cli = path.join(configDir, "cli.json");
  const tui = path.join(configDir, "tui.json");
  const target = existsSync(cli) || !existsSync(tui) ? { file: cli, key: "plugins" } : { file: tui, key: "plugin" };
  const data = existsSync(target.file) ? parseJsonc(readFileSync(target.file, "utf8"), target.file) : { $schema: "https://opencode.ai/v2/cli.json" };
  const list = Array.isArray(data[target.key]) ? data[target.key] : [];
  const norm = (p) => path.resolve(String(typeof p === "string" ? p : p?.package ?? ""));
  if (list.some((p) => norm(p) === path.resolve(dir))) return { file: target.file, changed: false };
  // Drop stale registrations of the same plugin from an older clone location.
  data[target.key] = [...list.filter((p) => !/agd-models\/?$/.test(String(typeof p === "string" ? p : p?.package ?? ""))), dir];
  ensureDir(configDir);
  writeFileSync(target.file, JSON.stringify(data, null, 2) + "\n");
  return { file: target.file, changed: true };
}

export function opencodeDebugAgents(root = process.cwd()) {
  // With Gentle AI installed each agent carries hundreds of permission rules: the JSON is several MB.
  // `opencode` resolves the project from $PWD, so pin it to the project root.
  const out = execPortable("opencode", ["debug", "agents", "--standalone"], { cwd: root, env: { ...process.env, PWD: root }, timeout: 120000, maxBuffer: 512 * 1024 * 1024 });
  return JSON.parse(out.slice(out.indexOf("[")));
}
