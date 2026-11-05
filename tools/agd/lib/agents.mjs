// Discovery of the agent ids OpenCode will load, read from the same files OpenCode reads.
//
// Why: in OpenCode 2.2.5 plugin `agent.transform` callbacks run before configuration and
// markdown agents are merged, so the editor only lists built-in agents. `editor.update(id)` on
// an id it does not know creates a stub that the configured agent is later merged onto (its
// prompt, mode and permissions survive; a model set in config wins over the stub). To avoid
// creating phantom agents for policy entries that do not exist, the guard only updates ids
// found here or among the built-ins.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseJsonc } from "./util.mjs";

export function opencodeGlobalConfigDir(env = process.env) {
  if (env.OPENCODE_CONFIG_DIR) return env.OPENCODE_CONFIG_DIR;
  const base = env.XDG_CONFIG_HOME || path.join(env.HOME || env.USERPROFILE || os.homedir(), ".config");
  return path.join(base, "opencode");
}

function idsFromConfigFile(file) {
  if (!existsSync(file)) return [];
  try {
    const cfg = parseJsonc(readFileSync(file, "utf8"), file);
    return [...Object.keys(cfg.agents ?? {}), ...Object.keys(cfg.agent ?? {})];
  } catch {
    return [];
  }
}

function idsFromMarkdownDir(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.slice(0, -3));
}

export function discoverAgentIds(root, env = process.env) {
  const ids = new Set();
  const global = opencodeGlobalConfigDir(env);
  for (const dir of [global, path.join(root, ".opencode")]) {
    for (const name of ["opencode.json", "opencode.jsonc", "config.json"]) for (const id of idsFromConfigFile(path.join(dir, name))) ids.add(id);
    for (const sub of ["agents", "agent"]) for (const id of idsFromMarkdownDir(path.join(dir, sub))) ids.add(id);
  }
  for (const name of ["opencode.json", "opencode.jsonc"]) for (const id of idsFromConfigFile(path.join(root, name))) ids.add(id);
  return ids;
}
