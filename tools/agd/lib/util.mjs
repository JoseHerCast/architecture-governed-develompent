// Shared, dependency-free helpers for the agd CLI and the OpenCode guard plugin.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

export const AGD_VERSION = "0.8.0";

/** Marker file that identifies a governed project root. */
export const GOVERNANCE_FILE = ".engineering/governance.json";

export class AgdError extends Error {
  constructor(message, { code = "AGD_ERROR", exitCode = 1 } = {}) {
    super(message);
    this.code = code;
    this.exitCode = exitCode;
  }
}

/** Remove // and /* *\/ comments and trailing commas, keeping string contents intact. */
export function stripJsonc(text) {
  let out = "";
  let inString = false;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += n ?? "";
        i++;
      } else if (c === quote) {
        inString = false;
      }
      continue;
    }
    if (c === '"') {
      inString = true;
      quote = c;
      out += c;
    } else if (c === "/" && n === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && n === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else {
      out += c;
    }
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

export function parseJsonc(text, source = "<jsonc>") {
  try {
    return JSON.parse(stripJsonc(text.replace(/^﻿/, "")));
  } catch (error) {
    throw new AgdError(`Invalid JSON in ${source}: ${error.message}`, { code: "INVALID_JSON" });
  }
}

export function readJsonc(file) {
  return parseJsonc(readFileSync(file, "utf8"), file);
}

export function writeJson(file, value) {
  ensureDir(path.dirname(file));
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

export function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * Content fingerprint that is stable across operating systems: text files are hashed with LF line
 * endings, so a Windows checkout (core.autocrlf=true → CRLF) and the Git object (LF) match.
 * Binary content (NUL byte in the first 8 KB) is hashed as is.
 */
export function contentSha256(data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
  if (buf.subarray(0, 8192).includes(0)) return sha256(buf);
  return sha256(buf.toString("utf8").replace(/\r\n/g, "\n"));
}

export function fileSha256(file) {
  return contentSha256(readFileSync(file));
}

/** Always use forward slashes for repository-relative paths. */
export function toPosix(p) {
  return p.split(path.sep).join("/");
}

/** Repository-relative POSIX path, or null when `target` is outside `root`. */
export function relPath(root, target) {
  const abs = path.resolve(root, target);
  const rel = path.relative(root, abs);
  if (rel === "" ) return ".";
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return toPosix(rel);
}

/** Walk up from `start` until a directory containing .engineering/governance.json is found. */
export function findProjectRoot(start = process.cwd()) {
  let dir = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(dir, GOVERNANCE_FILE))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function requireProjectRoot(start) {
  const root = findProjectRoot(start);
  if (!root) {
    throw new AgdError(
      `No governed project found from ${start ?? process.cwd()} (missing ${GOVERNANCE_FILE}). Run "agd init" first.`,
      { code: "NO_PROJECT" },
    );
  }
  return root;
}

export function slugify(text, max = 48) {
  const slug = text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, max).replace(/-+$/g, "") || "change";
}

export function today() {
  return new Date().toISOString().slice(0, 10);
}

export function nowIso() {
  return new Date().toISOString();
}

/** mtime-keyed cache so the plugin can re-read policy files cheaply on every hook call. */
export function cachedReader(parse) {
  const cache = new Map();
  return (file) => {
    let mtime;
    try {
      mtime = statSync(file).mtimeMs;
    } catch {
      cache.delete(file);
      return undefined;
    }
    const hit = cache.get(file);
    if (hit && hit.mtime === mtime) return hit.value;
    const value = parse(file);
    cache.set(file, { mtime, value });
    return value;
  };
}

export function compareSemver(a, b) {
  const pa = String(a).replace(/^v/, "").split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/, "").split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0) ? -1 : 1;
  }
  return 0;
}

export function bumpSemver(version, level) {
  const [major, minor, patch] = String(version).replace(/^v/, "").split(".").map((x) => Number.parseInt(x, 10) || 0);
  if (level === "major") return `${major + 1}.0.0`;
  if (level === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

export function uniq(values) {
  return [...new Set(values)];
}

/** Quote one argument for cmd.exe. */
function quoteWin(arg) {
  const a = String(arg);
  return /^[\w@%+=:,./\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`;
}

/**
 * spawnSync that also runs .cmd shims (npm, npx, opencode, gentle-ai) on Windows. They need a shell there, and
 * Node >= 22 deprecates passing an args array together with `shell` (DEP0190), so the command line is quoted here.
 */
export function spawnPortable(cmd, args = [], options = {}) {
  if (process.platform !== "win32") return spawnSync(cmd, args, options);
  return spawnSync([cmd, ...args].map(quoteWin).join(" "), { ...options, shell: true });
}

/** execFileSync equivalent on top of spawnPortable: returns stdout, throws on failure. */
export function execPortable(cmd, args = [], options = {}) {
  const r = spawnPortable(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (exit ${r.status}): ${String(r.stderr ?? "").trim().split("\n")[0]}`);
  return r.stdout;
}
