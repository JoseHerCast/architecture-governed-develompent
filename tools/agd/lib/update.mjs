// Controlled updates of the pinned stack: discover new versions, fetch their checksums, rewrite
// stack.lock.json (keeping the previous lock for rollback). Installing is done by stack.mjs.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgdError, compareSemver, parseJsonc, spawnPortable } from "./util.mjs";

const IS_WIN = process.platform === "win32";

/** Components that can be updated, and the components that must move with them. */
export const UPDATABLE = ["opencode", "gentle-ai", "engram", "bmad-method", "langfuse-plugin"];
export const LOCKSTEP = { opencode: ["opencode-plugin-sdk"] };

const PLATFORM_KEYS = [
  ["darwin", "amd64", "tar.gz"],
  ["darwin", "arm64", "tar.gz"],
  ["linux", "amd64", "tar.gz"],
  ["linux", "arm64", "tar.gz"],
  ["windows", "amd64", "zip"],
  ["windows", "arm64", "zip"],
];

export function isStable(version) {
  return /^v?\d+\.\d+\.\d+$/.test(version);
}

export function pickLatest(versions) {
  const stable = versions.map((v) => v.replace(/^v/, "")).filter(isStable);
  return stable.sort(compareSemver).at(-1) ?? null;
}

export function majorOf(v) {
  return Number(String(v).replace(/^v/, "").split(".")[0]);
}

/** Parse a goreleaser checksums.txt into { "<os>_<arch>": sha256 } for the given asset template. */
export function parseChecksums(text, assetTemplate, version) {
  const byName = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([a-f0-9]{64})\s+\*?(\S+)$/.exec(line.trim());
    if (m) byName.set(m[2], m[1]);
  }
  const out = {};
  for (const [os_, arch, ext] of PLATFORM_KEYS) {
    const name = assetTemplate.replace("{version}", version).replace("{os}", os_).replace("{arch}", arch).replace("{ext}", ext);
    if (byName.has(name)) out[`${os_}_${arch}`] = byName.get(name);
  }
  return out;
}

function run(cmd, args, timeout = 120000) {
  const r = spawnPortable(cmd, args, { encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** Network resolvers; injectable for tests. Uses git and npm, not the rate-limited GitHub API. */
export const defaultResolvers = {
  npmVersions(pkg) {
    const r = run("npm", ["view", pkg, "versions", "--json"]);
    if (!r.ok) throw new AgdError(`npm view ${pkg} failed: ${r.stderr.trim()}`);
    return [JSON.parse(r.stdout)].flat();
  },
  npmLatest(pkg) {
    const r = run("npm", ["view", pkg, "dist-tags.latest"]);
    if (!r.ok) throw new AgdError(`npm view ${pkg} failed: ${r.stderr.trim()}`);
    return r.stdout.trim();
  },
  gitTags(repo) {
    const r = run("git", ["ls-remote", "--tags", "--refs", `https://github.com/${repo}.git`]);
    if (!r.ok) throw new AgdError(`git ls-remote ${repo} failed: ${r.stderr.trim()}`);
    return r.stdout.split("\n").map((l) => l.split("refs/tags/")[1]).filter(Boolean);
  },
  checksums(repo, version) {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "agd-sum-"));
    try {
      const file = path.join(tmp, "checksums.txt");
      const r = run("curl", ["-fsSL", "--retry", "3", "-o", file, `https://github.com/${repo}/releases/download/v${version}/checksums.txt`]);
      if (!r.ok) throw new AgdError(`Could not download checksums.txt for ${repo} v${version}: ${r.stderr.trim()}`);
      return readFileSync(file, "utf8");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  },
};

/** Latest stable version available for a component. */
export function latestVersion(component, resolvers = defaultResolvers) {
  if (component.kind === "github-release") return pickLatest(resolvers.gitTags(component.repo));
  if (component.package) return resolvers.npmLatest(component.package);
  return null;
}

/**
 * Plan an update. Returns { changes: [{ name, from, to, major, blocked, reason }], errors }.
 * options: { components[], to (single component only), allowMajor }
 */
export function planUpdate(stack, { components, to, allowMajor = false } = {}, resolvers = defaultResolvers) {
  const names = components?.length ? components : UPDATABLE;
  for (const n of names) if (!UPDATABLE.includes(n)) throw new AgdError(`"${n}" is not updatable (choose from ${UPDATABLE.join(", ")})`);
  if (to && names.length !== 1) throw new AgdError("--to needs exactly one component");
  const changes = [];
  for (const name of names) {
    const c = stack.components[name];
    let target;
    try {
      target = to ? to.replace(/^v/, "") : latestVersion(c, resolvers);
    } catch (error) {
      changes.push({ name, from: c.version, to: null, blocked: true, reason: error.message });
      continue;
    }
    if (!target || target === c.version) {
      changes.push({ name, from: c.version, to: c.version, upToDate: true });
      continue;
    }
    const major = majorOf(target) !== majorOf(c.version);
    const blocked = major && !allowMajor;
    changes.push({ name, from: c.version, to: target, major, downgrade: compareSemver(target, c.version) < 0, blocked, reason: blocked ? "major version change: review its changelog and compatibility, then re-run with --allow-major" : null });
    for (const follower of LOCKSTEP[name] ?? []) {
      const f = stack.components[follower];
      if (f.version !== target) changes.push({ name: follower, from: f.version, to: target, follows: name, major, blocked, reason: blocked ? `moves with ${name}` : null });
    }
  }
  return { changes };
}

/** Build the new lock object, fetching checksums for release components. */
export function applyPlan(stack, plan, resolvers = defaultResolvers, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const next = structuredClone(stack);
  const applied = [];
  for (const ch of plan.changes) {
    if (ch.upToDate || ch.blocked || !ch.to) continue;
    const c = next.components[ch.name];
    if (c.kind !== "github-release" && c.package) {
      // The exact version must exist on npm (lockstep followers such as the SDK may lag behind).
      if (!resolvers.npmVersions(c.package).includes(ch.to)) throw new AgdError(`${c.package}@${ch.to} is not published on npm`);
    }
    if (c.kind === "github-release") {
      const sums = parseChecksums(resolvers.checksums(c.repo, ch.to), c.asset, ch.to);
      const missing = Object.keys(c.sha256 ?? {}).filter((k) => !sums[k]);
      if (!Object.keys(sums).length) throw new AgdError(`No checksums for ${c.repo} v${ch.to} matched ${c.asset}`);
      if (missing.length) throw new AgdError(`${c.repo} v${ch.to} no longer publishes assets for: ${missing.join(", ")}`);
      c.sha256 = sums;
    }
    c.version = ch.to;
    applied.push(ch);
  }
  if (applied.length) {
    next.verified_on = today;
    next.stack_version = bumpStackVersion(stack.stack_version, today);
  }
  return { next, applied };
}

export function bumpStackVersion(current, today) {
  const [y, m] = today.split("-");
  const prefix = `${y}.${Number(m)}`;
  const [cy, cm, n] = String(current).split(".");
  return `${cy}.${cm}` === prefix ? `${prefix}.${Number(n) + 1}` : `${prefix}.1`;
}

export function previousLockFile(stackFile) {
  return path.join(path.dirname(stackFile), ".stack.lock.previous.json");
}

export function writeLock(stackFile, next) {
  copyFileSync(stackFile, previousLockFile(stackFile));
  writeFileSync(stackFile, JSON.stringify(next, null, 2) + "\n");
}

export function rollbackLock(stackFile) {
  const prev = previousLockFile(stackFile);
  if (!existsSync(prev)) throw new AgdError("No previous lock to roll back to (.stack.lock.previous.json). Use git to restore stack.lock.json.");
  const current = readFileSync(stackFile);
  const previous = parseJsonc(readFileSync(prev, "utf8"), prev);
  writeFileSync(prev, current);
  writeFileSync(stackFile, JSON.stringify(previous, null, 2) + "\n");
  return previous;
}
