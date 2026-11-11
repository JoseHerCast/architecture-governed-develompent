// Pure policy decisions shared by the CLI and the OpenCode guard plugin.
// Nothing here performs I/O except the explicit `load*` helpers, so it is easy to test.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { PATHS } from "./config.mjs";
import { literalPrefix, matchAny } from "./glob.mjs";

// ---------------------------------------------------------------------------
// Model routing
// ---------------------------------------------------------------------------

/** "provider/model#variant" -> { providerID, id, variant } */
export function parseModelRef(ref) {
  if (typeof ref !== "string" || !ref.includes("/")) return null;
  const [main, variant] = ref.split("#");
  const slash = main.indexOf("/");
  return { providerID: main.slice(0, slash), id: main.slice(slash + 1), variant: variant || undefined };
}

export function formatModelRef(model) {
  if (!model) return "unknown";
  const provider = model.providerID ?? model.provider ?? "?";
  const id = model.id ?? model.modelID ?? model.model ?? "?";
  const variant = model.variant && model.variant !== "default" ? `#${model.variant}` : "";
  return `${provider}/${id}${variant}`;
}

/** True when the actual model satisfies an allowed reference. A reference without a variant accepts any variant. */
export function modelMatches(actual, allowedRef) {
  const allowed = parseModelRef(allowedRef);
  if (!allowed || !actual) return false;
  const provider = actual.providerID ?? actual.provider;
  const id = actual.id ?? actual.modelID ?? actual.model;
  if (provider !== allowed.providerID || id !== allowed.id) return false;
  if (!allowed.variant) return true;
  return (actual.variant ?? "default") === allowed.variant;
}

/** Resolve the routing rule for an agent: { role, models[] } or null when unmapped. */
export function agentRule(models, agent) {
  const role = models.agents?.[agent];
  if (!role) return null;
  const def = models.roles?.[role];
  if (!def || !Array.isArray(def.models) || def.models.length === 0) return { role, models: [], invalid: true };
  return { role, models: def.models };
}

/**
 * Classify a model selection.
 * status: compliant | violation | unmapped | auxiliary | invalid-policy
 */
export function classifyRoute(models, { agent, model, kind = "primary" }) {
  if (kind !== "primary" || (models.auxiliary_agents ?? []).includes(agent)) {
    return { status: "auxiliary", role: null, expected: [] };
  }
  const rule = agentRule(models, agent);
  if (!rule) return { status: "unmapped", role: null, expected: [] };
  if (rule.invalid) return { status: "invalid-policy", role: rule.role, expected: [] };
  const ok = rule.models.some((ref) => modelMatches(model, ref));
  return { status: ok ? "compliant" : "violation", role: rule.role, expected: rule.models };
}

/** Whether a classified route must be blocked under the configured mode. */
export function shouldBlock(models, route) {
  if (models.mode !== "enforce") return false;
  if (route.status === "violation" || route.status === "invalid-policy") return true;
  return route.status === "unmapped" && models.unmapped_agents === "deny";
}

// ---------------------------------------------------------------------------
// Governance (file and shell access)
// ---------------------------------------------------------------------------

const EDIT_ACTIONS = new Set(["edit", "write", "patch", "apply_patch", "multiedit"]);
const SHELL_ACTIONS = new Set(["shell", "bash"]);

export function isEditAction(action) {
  return EDIT_ACTIONS.has(action);
}

export function isShellAction(action) {
  return SHELL_ACTIONS.has(action);
}

export function changeIsApproved(root, gov, id) {
  if (!id) return false;
  const dir = path.join(root, gov.changes_dir ?? "changes", "approved");
  if (!existsSync(dir)) return false;
  return readdirSync(dir).some((e) => e === id || e.startsWith(`${id}-`));
}

const DENY = (code, message) => ({ effect: "deny", code, message });

/** Design agents (and the BMAD skills they run) may edit the baseline; implementation agents may not. */
export function isDesignAgent(gov, agent) {
  return Boolean(agent) && (gov.design_agents ?? []).includes(agent);
}

/**
 * Whether the baseline is open to this agent: while a human keeps a design window open
 * (`agd change design <CR>`, passed as ctx.designWindow) any agent may; otherwise only design agents by name.
 */
export function mayEditBaseline(gov, ctx = {}) {
  return Boolean(ctx.designWindow?.cr) || isDesignAgent(gov, ctx.agent);
}
const PASS = { effect: null };

/**
 * Decide whether an agent may edit a repository-relative path.
 * Returns { effect: "deny"|"ask"|null, code, message }; null means "no opinion" (keep OpenCode's decision).
 */
export function evaluateEdit(gov, rel, ctx = {}) {
  if (rel === null) return PASS; // outside the project: not governed here
  const path_ = rel.replace(/^\.\//, "");
  if (matchAny(path_, gov.human_only_paths)) {
    return DENY(
      "AGD_HUMAN_ONLY",
      `AGD: "${path_}" is human-only (approvals, baseline, governance config and gates). ` +
        `Agents cannot change it. If a change is needed, describe it in a change request under ${gov.changes_dir}/proposed/.`,
    );
  }
  if (matchAny(path_, gov.normative_paths) && !mayEditBaseline(gov, ctx)) {
    return DENY(
      "AGD_NORMATIVE",
      `AGD: "${path_}" is part of the approved engineering baseline (design, architecture, business rules, stories). ` +
        `Implementation must respect it, not change it. If this work needs a different design, stop and open a change request ` +
        `("node ${PATHS.vendoredCli} change new …" with the impact analysis), then ask the user to type "!agd change design CR-XXXX" ` +
        `to open its design window, and wait; a human approves the result.`,
    );
  }
  if (gov.runtime?.implementation_edits === "require-active-change" && matchAny(path_, gov.implementation_paths)) {
    if (!ctx.activeChange || !ctx.activeChangeApproved) {
      return DENY(
        "AGD_NO_ACTIVE_CHANGE",
        `AGD: implementation edits require an approved, started change request (human runs "agd change start <CR-ID>").`,
      );
    }
  }
  return PASS;
}

const READ_ONLY_COMMANDS = new Set([
  "cat", "less", "more", "head", "tail", "grep", "egrep", "fgrep", "rg", "ag", "ls", "tree", "wc", "diff", "file", "stat",
  "sha256sum", "shasum", "md5sum", "jq", "echo", "printf", "pwd", "realpath", "dirname", "basename", "sort", "uniq", "cut",
  "bat", "type", "get-content", "select-string", "test", "[", "cd",
  // PowerShell / cmd.exe readers and pure pipeline stages
  "gc", "dir", "gci", "get-childitem", "test-path", "resolve-path", "get-item", "gi", "get-itemproperty", "get-filehash",
  "measure-object", "select-object", "where-object", "sort-object", "format-list", "format-table", "out-string",
  "convertfrom-json", "convertto-json", "compare-object", "write-output", "write-host", "join-path", "split-path",
  "get-location", "get-date", "get-command", "findstr", "fc",
]);
// Git commands that never write the working tree (refs, config and remotes are not baseline files).
const GIT_READ = new Set([
  "diff", "log", "show", "status", "blame", "ls-files", "grep", "rev-parse", "describe", "shortlog", "cat-file",
  "branch", "rev-list", "merge-base", "merge-tree", "ls-tree", "for-each-ref", "name-rev", "reflog", "check-ignore",
  "count-objects", "whatchanged", "range-diff", "cherry", "remote", "fetch", "config", "tag", "version", "help",
]);
// Subcommands that are read-only only with these actions (`git stash pop` or `git worktree add` change files).
const GIT_READ_ACTIONS = { stash: new Set(["list", "show"]), worktree: new Set(["list"]) };
const COPY_COMMANDS = new Set(["cp", "copy", "copy-item", "cpi"]);
const AGD_AGENT_SUBCOMMANDS = new Set(["context", "preflight", "verify", "status", "routing", "usage", "limits", "models", "doctor", "help", "--help", "version", "list", "arch", "plan"]);
const AGD_AGENT_CHANGE_SUBCOMMANDS = new Set(["new", "draft", "adr", "list", "show", "rebase", "digest"]);
const AGD_AGENT_BMAD_SUBCOMMANDS = new Set(["import", "status"]);

function agentMayRun(args, design = false) {
  // `agd docs new` writes into the baseline: only with an open design window or as a design agent.
  // `agd docs` / `agd docs assess` are read-only.
  if (args[0] === "docs") return args[1] === "new" ? design : true;
  // Switching the profile or seeding profiles edits models.json (human-only); listing them is a read.
  if (args[0] === "models" && ((args[1] === "profile" && args[2]) || args[1] === "profiles")) return false;
  if (AGD_AGENT_SUBCOMMANDS.has(args[0])) return true;
  if (args[0] === "change") return AGD_AGENT_CHANGE_SUBCOMMANDS.has(args[1]);
  if (args[0] === "bmad") return AGD_AGENT_BMAD_SUBCOMMANDS.has(args[1] ?? "status");
  return false;
}

function tokenize(segment) {
  return (segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((t) => t.replace(/^["']|["']$/g, ""));
}

function stripEnvAssignments(tokens) {
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i++;
  return tokens.slice(i);
}

/** Identify `agd` invocations: agd, agd.mjs, node .../agd.mjs, npx agd. Returns args after the program or null. */
function agdArgs(tokens) {
  const t = stripEnvAssignments(tokens);
  if (!t.length) return null;
  const isAgd = (x) => /(^|[\\/])agd(\.mjs|\.cmd|\.ps1)?$/.test(x);
  if (isAgd(t[0])) return t.slice(1);
  if (/(^|[\\/])(node|bun|deno)(\.exe)?$/.test(t[0]) && t[1] && isAgd(t[1])) return t.slice(2);
  if (t[0] === "npx" && t[1] && isAgd(t[1])) return t.slice(2);
  return null;
}

/** Destination of a copy command (cp a b · Copy-Item a -Destination b), or null when it cannot be told. */
function copyDestination(tokens) {
  const i = tokens.findIndex((t) => /^-(destination|dest|d)$/i.test(t));
  if (i !== -1) return tokens[i + 1] ?? null;
  const positional = tokens.slice(1).filter((t, j, all) => !t.startsWith("-") && !/^-(path|literalpath|lp|filter|include|exclude)$/i.test(all[j - 1] ?? ""));
  return positional.length >= 2 ? positional.at(-1) : null;
}

function segmentIsReadOnly(segment, protectedPrefixes = []) {
  const unquoted = segment.replace(/"[^"]*"|'[^']*'/g, '""');
  if (/(^|[^0-9&>=])>{1,2}(?!\s*&|\s*\/dev\/null)/.test(unquoted) || /\btee\b/.test(unquoted)) return false;
  if (/\bsed\b.*\s-i/.test(unquoted) || /\bperl\b.*\s-[a-z]*i/.test(unquoted)) return false;
  let tokens = stripEnvAssignments(tokenize(segment));
  // PowerShell `$x = <command>` only stores the command's output: judge the command.
  if (/^\$[\w:]+$/.test(tokens[0] ?? "") && tokens[1] === "=") tokens = tokens.slice(2);
  if (!tokens.length) return true;
  const cmd = tokens[0].toLowerCase().replace(/\.exe$/, "");
  if (cmd === "git") {
    const args = tokens.slice(1).filter((t) => !t.startsWith("-"));
    const sub = args[0];
    if (GIT_READ_ACTIONS[sub]) return GIT_READ_ACTIONS[sub].has(args[1] ?? "list");
    return GIT_READ.has(sub);
  }
  if (COPY_COMMANDS.has(cmd)) {
    // Copying out of a protected path is a read; the destination must be a literal path outside them.
    const dest = copyDestination(tokens);
    if (!dest || dest.includes("$") || dest.includes("%")) return false;
    const norm = dest.replace(/\\/g, "/").replace(/^\.\//, "");
    return !protectedPrefixes.some((p) => norm === p || norm.startsWith(`${p}/`) || norm.includes(`/${p}/`) || norm.endsWith(`/${p}`));
  }
  if (cmd === "find") return !tokens.some((t) => ["-delete", "-exec", "-execdir", "-ok", "-fprint"].includes(t));
  const agd = agdArgs(tokens);
  if (agd) return agentMayRun(agd, true); // writes by `docs new` are already restricted to design agents below
  return READ_ONLY_COMMANDS.has(cmd);
}

/** Split a command line on unquoted `&&`, `||`, `;`, `|` and newlines. */
export function splitShell(command) {
  const parts = [];
  let current = "";
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      current += c;
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"') current += command[++i] ?? "";
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      current += c;
    } else if (c === ";" || c === "\n" || c === "|" || (c === "&" && command[i + 1] === "&")) {
      if ((c === "|" && command[i + 1] === "|") || c === "&") i++;
      parts.push(current);
      current = "";
    } else current += c;
  }
  parts.push(current);
  return parts.map((s) => s.trim()).filter(Boolean);
}

/** True when the command runs `agd preflight` (the agent consulted the baseline before editing). */
export function runsPreflight(command) {
  return splitShell(command).some((segment) => agdArgs(tokenize(segment))?.[0] === "preflight");
}

// Human-only agd operations, even when smuggled inside another command (curl JSON, python -c, scripts).
const HIDDEN_HUMAN_COMMAND = /\bagd(?:\.mjs|\.cmd|\.ps1)?["'\\]*\s+["'\\]*(?:change\s+(?:approve|reject|promote|close|start|stop|design)|update|install)\b/;
const SESSION_SHELL_API = /\/api\/session\/[^\s/]+\/shell/;

/** Decide whether an agent may run a shell command. */
export function evaluateShell(gov, command, _ctx = {}) {
  if (gov.runtime?.shell_guard === false) return PASS;
  if (SESSION_SHELL_API.test(command)) {
    return DENY("AGD_HUMAN_COMMAND", "AGD: agents may not drive OpenCode's session shell API; that channel is for the human (`!` shell mode).");
  }
  for (const segment of splitShell(command)) {
    const args = agdArgs(tokenize(segment));
    if (args) {
      if (!agentMayRun(args, mayEditBaseline(gov, _ctx))) {
        return DENY(
          "AGD_HUMAN_COMMAND",
          `AGD: "agd ${args.slice(0, 2).join(" ")}" is a human-only command (approvals, design windows, promotion, installs, updates). Ask the user to run it.`,
        );
      }
    }
  }
  if (HIDDEN_HUMAN_COMMAND.test(command)) {
    return DENY("AGD_HUMAN_COMMAND", "AGD: approvals, design windows, promotions, installs and updates are human-only. Ask the user to run it (in OpenCode: `!agd …`).");
  }
  // The vendored CLI lives under .engineering/ but invoking it is governed above, not a write.
  const scanned = command.split(PATHS.vendoredCli).join(" agd ");
  // Directory prefixes without the trailing slash also catch `cd docs/architecture && …`.
  const guarded = mayEditBaseline(gov, _ctx) ? gov.human_only_paths : [...gov.human_only_paths, ...gov.normative_paths];
  const prefixes = guarded.map((g) => literalPrefix(g).replace(/\/$/, "")).filter((p) => p.length > 1);
  const mentioned = prefixes.filter((p) => scanned.includes(p));
  if (!mentioned.length) return PASS;
  // Fail closed: once a protected path is mentioned, every segment must be read-only.
  const writing = splitShell(scanned).filter((s) => !segmentIsReadOnly(s, prefixes));
  if (!writing.length) return PASS;
  return DENY(
    "AGD_SHELL_PROTECTED",
    `AGD: shell command would modify protected paths (${mentioned.join(", ")}). ` +
      `The baseline (docs/) is changed only inside a change request's design window or by design agents; approvals and governance files are human-only.`,
  );
}
