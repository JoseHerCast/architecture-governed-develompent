// Replayable evidence: a met criterion proved by running the app's control CLI (verification.control_cli) with
// recorded arguments. agd stores only the arguments; the command prefix always comes from governance (the base ref's
// in CI), and it runs without a shell, with a timeout and a reduced environment. Pass = exit code 0.
import { spawnSync } from "node:child_process";
import { DEFAULT_GOVERNANCE } from "./config.mjs";
import { AgdError } from "./util.mjs";

/**
 * Split a command line into arguments: whitespace separates them, single or double quotes group text (the quotes
 * are removed, the other kind is kept literally). No escapes, no variables, no operators: ";", "&&" or "|" are
 * plain arguments. Throws on an unclosed quote.
 */
export function splitArgs(text) {
  const out = [];
  let current = null;
  let quote = null;
  for (const ch of String(text)) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      current ??= "";
    } else if (/\s/.test(ch)) {
      if (current !== null) out.push(current);
      current = null;
    } else current = (current ?? "") + ch;
  }
  if (quote) throw new AgdError(`Unclosed ${quote} quote in "${text}"`, { code: "CR_CRITERIA_INVALID" });
  if (current !== null) out.push(current);
  return out;
}

/** verification.replay_timeout_seconds (default 120), in seconds. */
export function replayTimeoutSeconds(gov) {
  const n = Number(gov.verification?.replay_timeout_seconds);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_GOVERNANCE.verification.replay_timeout_seconds;
}

// Only what a process needs to start and find its tools; secrets in the caller's environment stay out.
const KEPT_ENV = new Set(["PATH", "PATHEXT", "HOME", "USERPROFILE", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "CI"]);

/** The reduced environment a replay runs with. */
export function replayEnv(env = process.env) {
  return Object.fromEntries(Object.keys(env).filter((k) => KEPT_ENV.has(k.toUpperCase())).map((k) => [k, env[k]]));
}

const lastLine = (text) => String(text ?? "").trim().split(/\r?\n/).pop()?.slice(0, 300) ?? "";

/**
 * Run `<controlCli> <args>` from `root`, without a shell. `controlCli` and `args` are command lines (split with
 * splitArgs). Returns { ok, command, status, reason }: `reason` says why it failed ("exit 3: <last output line>",
 * "timed out after 120 s", "…: spawn ENOENT").
 */
export function runReplay(root, controlCli, args, { timeoutSeconds = DEFAULT_GOVERNANCE.verification.replay_timeout_seconds } = {}) {
  const prefix = splitArgs(controlCli);
  const command = `${String(controlCli).trim()} ${String(args).trim()}`.trim();
  if (!prefix.length) return { ok: false, command, status: null, reason: "verification.control_cli is empty, so there is no control CLI to replay with" };
  const [file, ...first] = prefix;
  const r = spawnSync(file, [...first, ...splitArgs(args)], {
    cwd: root,
    shell: false,
    env: replayEnv(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: timeoutSeconds * 1000,
    windowsHide: true,
  });
  if (r.error?.code === "ETIMEDOUT") return { ok: false, command, status: null, reason: `timed out after ${timeoutSeconds} s (verification.replay_timeout_seconds)` };
  if (r.error) return { ok: false, command, status: null, reason: `could not start ${file}: ${r.error.message}` };
  if (r.status === 0) return { ok: true, command, status: 0, reason: null };
  const said = lastLine(r.stderr) || lastLine(r.stdout);
  return { ok: false, command, status: r.status, reason: `${r.status === null ? `killed by ${r.signal}` : `exit ${r.status}`}${said ? `: ${said}` : ""}` };
}
