import { execFileSync } from "node:child_process";
import { AgdError } from "./util.mjs";

export function git(root, args, { allowFail = false, raw = false } = {}) {
  try {
    const out = execFileSync("git", args, { cwd: root, encoding: raw ? "buffer" : "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
    return raw ? out : out.replace(/\n$/, "");
  } catch (error) {
    if (allowFail) return null;
    const stderr = error.stderr ? error.stderr.toString().trim() : error.message;
    throw new AgdError(`git ${args.join(" ")} failed: ${stderr}`, { code: "GIT" });
  }
}

export function isGitRepo(root) {
  return git(root, ["rev-parse", "--is-inside-work-tree"], { allowFail: true }) === "true";
}

export function mergeBase(root, base, head = "HEAD") {
  return git(root, ["merge-base", base, head]);
}

/** [{ path, added, deleted }] for base..head, without rename detection (each side counted). */
export function diffNumstat(root, base, head = "HEAD") {
  const out = git(root, ["diff", "--numstat", "--no-renames", base, head]);
  if (!out) return [];
  return out.split("\n").map((line) => {
    const [a, d, ...rest] = line.split("\t");
    return { path: rest.join("\t"), added: a === "-" ? 0 : Number(a), deleted: d === "-" ? 0 : Number(d) };
  });
}

export function commitMessages(root, base, head = "HEAD") {
  return git(root, ["log", "--format=%B%x00", `${base}..${head}`], { allowFail: true }) ?? "";
}

export function currentBranch(root) {
  return git(root, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true });
}

/** File content at a ref as a Buffer, or null when absent. */
export function showFile(root, ref, file) {
  return git(root, ["show", `${ref}:${file}`], { allowFail: true, raw: true });
}

export function listTree(root, ref, dir) {
  const out = git(root, ["ls-tree", "--name-only", `${ref}`, `${dir.replace(/\/$/, "")}/`], { allowFail: true });
  return out ? out.split("\n").filter(Boolean) : [];
}

export function lsFiles(root) {
  const out = git(root, ["ls-files"], { allowFail: true });
  return out ? out.split("\n").filter(Boolean) : [];
}

export function userName(root) {
  return git(root, ["config", "user.name"], { allowFail: true });
}
