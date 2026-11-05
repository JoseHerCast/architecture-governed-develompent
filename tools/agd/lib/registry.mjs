// Per-machine list of governed projects, so `agd update --all-projects` can refresh every one.
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { GOVERNANCE_FILE, writeJson } from "./util.mjs";

export function registryFile(env = process.env) {
  if (env.AGD_HOME) return path.join(env.AGD_HOME, "projects.json");
  const base =
    process.platform === "win32"
      ? env.APPDATA || path.join(os.homedir(), "AppData", "Roaming")
      : env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), ".config");
  return path.join(base, "agd", "projects.json");
}

export function listProjects() {
  const file = registryFile();
  if (!existsSync(file)) return [];
  try {
    return JSON.parse(readFileSync(file, "utf8")).projects ?? [];
  } catch {
    return [];
  }
}

export function registerProject(root) {
  const abs = path.resolve(root);
  const projects = listProjects().filter((p) => p !== abs);
  projects.push(abs);
  writeJson(registryFile(), { projects: projects.sort() });
}

/** Registered projects that still exist and are still governed. */
export function liveProjects() {
  return listProjects().filter((p) => existsSync(path.join(p, GOVERNANCE_FILE)));
}
