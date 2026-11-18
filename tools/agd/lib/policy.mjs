// Pure policy decisions shared by the CLI and the OpenCode guard plugin.
// Nothing here performs I/O except `changeIsApproved` and the protected-tree snapshot helpers at the end,
// so it is easy to test.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PATHS, isNormativePath, nonNormativeGlobs } from "./config.mjs";
import { git } from "./git.mjs";
import { literalPrefix, matchAny } from "./glob.mjs";
import { agentRole } from "./profiles.mjs";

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

/**
 * Resolve the routing rule for an agent: { role, models[] } or null when unmapped. With `ctx.designWindow`
 * open, the agent's `design_window_role` (when the policy maps one) replaces its usual role.
 */
export function agentRule(models, agent, ctx = {}) {
  const { role } = agentRole(models, agent, ctx);
  if (!role) return null;
  const def = models.roles?.[role];
  if (!def || !Array.isArray(def.models) || def.models.length === 0) return { role, models: [], invalid: true };
  return { role, models: def.models };
}

/**
 * Classify a model selection.
 * status: compliant | violation | unmapped | auxiliary | invalid-policy
 */
export function classifyRoute(models, { agent, model, kind = "primary", designWindow = null }) {
  if (kind !== "primary" || (models.auxiliary_agents ?? []).includes(agent)) {
    return { status: "auxiliary", role: null, expected: [] };
  }
  const rule = agentRule(models, agent, { designWindow });
  if (!rule) return { status: "unmapped", role: null, expected: [] };
  if (rule.invalid) return { status: "invalid-policy", role: rule.role, expected: [] };
  // A session that began before the design window opened is still on its usual model: that is allowed too.
  const usual = designWindow ? agentRule(models, agent) : null;
  const expected = usual && usual.role !== rule.role && !usual.invalid ? [...new Set([...rule.models, ...usual.models])] : rule.models;
  const ok = expected.some((ref) => modelMatches(model, ref));
  return { status: ok ? "compliant" : "violation", role: rule.role, expected };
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
    const restricted = (gov.restricted_paths ?? []).find((r) => matchAny(path_, [r.path]));
    if (restricted && !matchAny(path_, gov.human_only_paths.filter((p) => !(gov.restricted_paths ?? []).some((r) => r.path === p)))) {
      return DENY(
        "AGD_HUMAN_ONLY",
        `AGD: "${path_}" belongs to component "${restricted.component}", which a human listed in restricted_components: agents propose, the human writes. ` +
          `Describe the change for the user (the file, the exact edit and why) instead of making it.`,
      );
    }
    return DENY(
      "AGD_HUMAN_ONLY",
      `AGD: "${path_}" is human-only (approvals, baseline, governance config and gates). ` +
        `Agents cannot change it. If a change is needed, describe it in a change request under ${gov.changes_dir}/proposed/.`,
    );
  }
  if (isNormativePath(gov, path_) && !mayEditBaseline(gov, ctx)) {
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
// `add` and `commit` only move content into the index and the history: staging and committing the approved
// baseline is not editing it (the agent makes the approval commit, see agents/agd.md section 5).
const GIT_READ = new Set([
  "diff", "log", "show", "status", "blame", "ls-files", "grep", "rev-parse", "describe", "shortlog", "cat-file",
  "branch", "rev-list", "merge-base", "merge-tree", "ls-tree", "for-each-ref", "name-rev", "reflog", "check-ignore",
  "count-objects", "whatchanged", "range-diff", "cherry", "remote", "fetch", "config", "tag", "version", "help",
  "add", "commit",
]);
// Subcommands that are read-only only with these actions (`git stash pop` or `git worktree add` change files).
const GIT_READ_ACTIONS = { stash: new Set(["list", "show"]), worktree: new Set(["list"]) };
const COPY_COMMANDS = new Set(["cp", "copy", "copy-item", "cpi"]);
// ---------------------------------------------------------------------------
// agd commands: which ones an agent may run. One table for the direct form (`agd upgrade`), for the same
// command hidden inside another one (`bash -c "agd upgrade"`), and for the CLI itself.
// ---------------------------------------------------------------------------

/** Flags of the agd CLI that take no value (its argument parser reads this same set). */
export const BOOLEAN_FLAGS = new Set([
  "in-harness", "json", "strict", "all", "force", "dry-run", "deep", "setup-gentle-ai", "help",
  "check", "checks", "close", "ack", "markdown", "allow-major", "no-install", "all-projects", "rollback", "self", "locked", "no-bmad", "no-sync", "no-skill-registry", "baseline", "pending",
]);

const AGD_AGENT_SUBCOMMANDS = new Set(["context", "preflight", "verify", "status", "routing", "usage", "limits", "models", "doctor", "help", "version", "list", "arch", "plan", "garden", "metrics"]);
const AGD_AGENT_CHANGE_SUBCOMMANDS = new Set(["new", "draft", "adr", "list", "show", "rebase", "digest", "diff"]);
const AGD_AGENT_BMAD_SUBCOMMANDS = new Set(["import", "status"]);
// Human-only: they approve, open design windows, or write human-only files (installs, managed files, policy).
// `ci import` writes .engineering/ci-results.json, which feeds trust.
const AGD_HUMAN_SUBCOMMANDS = new Set(["install", "init", "upgrade", "update", "projects", "configure", "ci"]);
export const AGD_HUMAN_CHANGE_SUBCOMMANDS = ["approve", "reject", "promote", "close", "start", "stop", "design"];
const AGD_HUMAN_BMAD_SUBCOMMANDS = new Set(["install", "prune"]);

// ---------------------------------------------------------------------------
// Agent close: `agd change close` is human-only, except when the agent proves every acceptance criterion with
// a replay (change_control.agent_close, on by default). The guard checks it before the shell runs and the CLI
// checks it again for `--by agent`, the actor an agent close must declare.
// ---------------------------------------------------------------------------

/** The `--by` value an agent close declares; the CLI records it as `closed_by`. */
export const AGENT_ACTOR = "agent";

const criterionKey = (x) => String(x).trim().toUpperCase().replace(/^CR-\d+\//, "");
const REPLAY_ID = /^\s*(?:CR-\d+\/)?(AC-\d+)\s*=/i;

/**
 * What stops an agent from closing a change request with these statements: a list of reasons, empty when the
 * close is allowed. `criteria`: the IDs of the CR's acceptance criteria. `met`, `waived`: the stated IDs ("all"
 * allowed in `met`); `replay`: "AC-n=<args>" entries. `by` and `cwd` are checked only when given as keys.
 */
export function agentCloseProblems(gov, criteria, statements = {}) {
  const { by, status, met = [], waived = [], reasons = [], replay = [], cwd } = statements;
  const problems = [];
  if (gov.change_control?.agent_close === false) problems.push("change_control.agent_close is false in .engineering/governance.json");
  if ("by" in statements && String(by ?? "").trim().toLowerCase() !== AGENT_ACTOR) problems.push(`an agent close must declare itself with --by ${AGENT_ACTOR}`);
  if (cwd !== undefined) problems.push("an agent close acts on this project only: drop --cwd");
  if (status !== undefined && status !== "implemented") problems.push(`an agent may only close as implemented, not as ${status}`);
  if (!criteria.length) {
    problems.push("the change request has no acceptance criteria, so there is nothing to replay");
    return problems;
  }
  const waivedIds = waived.map(criterionKey);
  if (waivedIds.length || reasons.length) problems.push(`a criterion is waived (${waivedIds.join(", ") || "--reason given"}): only the human can accept a criterion that was not delivered`);
  const all = met.some((x) => criterionKey(x) === "ALL");
  const metIds = all ? criteria : met.map(criterionKey);
  const notMet = criteria.filter((id) => !metIds.includes(id));
  if (notMet.length) problems.push(`${notMet.join(", ")} ${notMet.length > 1 ? "are" : "is"} not stated as met (--met all)`);
  const replayed = new Set(replay.map((r) => REPLAY_ID.exec(String(r))?.[1]?.toUpperCase()).filter(Boolean));
  for (const id of criteria) if (!replayed.has(id)) problems.push(`agent close needs a --replay for ${id}`);
  return problems;
}

/** The statements of a `change close` command line, read like the CLI reads them (agdArguments flags). */
function closeStatements(flags) {
  const values = (v) => [v ?? []].flat().filter((x) => x !== true).map(String);
  const ids = (v) => values(v).flatMap((x) => x.split(",")).map((x) => x.trim()).filter(Boolean);
  const one = (v) => (v === undefined ? undefined : String(values(v).at(-1) ?? ""));
  const out = { by: one(flags.by), met: ids(flags.met), waived: ids(flags.waived), reasons: values(flags.reason), replay: values(flags.replay) };
  if (flags.status !== undefined) out.status = one(flags.status);
  if (flags.cwd !== undefined) out.cwd = one(flags.cwd);
  return out;
}

/**
 * Null when an agent may run this `change close` (positionals and flags parsed by agdArguments), otherwise the
 * reasons. `ctx.closeCriteria(id)` returns the criterion IDs of a change request (the guard reads them).
 */
function agentCloseDenial(gov, positionals, flags, ctx) {
  const id = positionals[2];
  if (!id || flags.help) return ["name the change request: change close CR-XXXX"];
  let criteria;
  try {
    if (typeof ctx.closeCriteria !== "function") throw new Error("no change request reader in this context");
    criteria = ctx.closeCriteria(id);
  } catch (error) {
    return [`AGD cannot read the change request ${id} to check its criteria (${error?.message ?? error})`];
  }
  const problems = agentCloseProblems(gov, criteria, closeStatements(flags));
  return problems.length ? problems : null;
}

/** Split agd arguments as the CLI does: positionals, and flags with every value given (`--paths a --paths b`). */
export function agdArguments(args) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const key = eq === -1 ? a.slice(2) : a.slice(2, eq);
      let value = true;
      if (eq !== -1) value = a.slice(eq + 1);
      else if (!BOOLEAN_FLAGS.has(key) && i + 1 < args.length && !args[i + 1].startsWith("--")) value = args[++i];
      (flags[key] ??= []).push(value);
    } else if (a === "-h") (flags.help ??= []).push(true);
    else if (a === "-C" && i + 1 < args.length) (flags.cwd ??= []).push(args[++i]); // alias of --cwd <dir>
    else positionals.push(a);
  }
  return { positionals, flags };
}

/**
 * Classify an agd command line (the arguments after the program): kind "agent" (agents may run it), "human"
 * (human-only) or "unknown" (not an agd command). `design`: the baseline is open to this agent.
 */
export function classifyAgd(args, { design = false } = {}) {
  const { positionals, flags } = agdArguments(args);
  const [cmd, sub, name] = positionals;
  const kind = (() => {
    if (!cmd) return "agent"; // prints the help
    // `agd docs new` writes into the baseline: only with an open design window or as a design agent.
    if (cmd === "docs") return sub === "new" && !design ? "human" : "agent";
    // Switching the profile or seeding profiles edits models.json (human-only); listing them is a read.
    // `metrics --baseline` writes .engineering/baseline-metrics.json (human-only); the report itself is a read.
    if (cmd === "metrics") return flags.baseline ? "human" : "agent";
    if (cmd === "models") return sub === "profiles" || (sub === "profile" && name) ? "human" : "agent";
    if (cmd === "change") return AGD_AGENT_CHANGE_SUBCOMMANDS.has(sub ?? "list") ? "agent" : AGD_HUMAN_CHANGE_SUBCOMMANDS.includes(sub) ? "human" : "unknown";
    if (cmd === "bmad") return AGD_AGENT_BMAD_SUBCOMMANDS.has(sub ?? "status") ? "agent" : AGD_HUMAN_BMAD_SUBCOMMANDS.has(sub) ? "human" : "unknown";
    if (AGD_AGENT_SUBCOMMANDS.has(cmd)) return "agent";
    return AGD_HUMAN_SUBCOMMANDS.has(cmd) ? "human" : "unknown";
  })();
  return { kind, positionals };
}

// `agd`, `agd.mjs`, `agd.cmd`, `agd.ps1` as a word anywhere in a command line, whatever launches it and
// however it is quoted: bash -c "agd …", cmd /c agd …, $(agd …), ['agd','…'], node …/agd.mjs ….
const AGD_WORD = /(?:^|[^A-Za-z0-9_.-])agd(?:\.mjs|\.cmd|\.ps1)?(?=["'\\]*(?:[\s,]|$))/g;

/** Arguments of every agd invocation found anywhere in a command string (quotes and escapes removed). */
export function findAgdInvocations(command) {
  const found = [];
  for (const m of String(command).matchAll(AGD_WORD)) {
    const rest = command.slice(m.index + m[0].length).split(/[;|&\n)`]/)[0];
    found.push(rest.split(/[\s,]+/).map((t) => t.replace(/["'\\[\]{}]/g, "")).filter(Boolean));
  }
  return found;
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
  if (agd) return classifyAgd(agd, { design: true }).kind === "agent"; // `docs new` is restricted in evaluateShell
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

export const PREFLIGHT_MIN_WORDS = 3;

/** Words of a preflight request that count (holding a letter or a digit). */
export const preflightWords = (request) => String(request ?? "").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/**
 * What an `agd preflight` in the command declares: { request, paths, ids }, or null when the command runs no
 * real preflight. `--help`, an empty request or one shorter than three words consult nothing and do not count.
 */
export function preflightDeclaration(command) {
  const list = (values) => (values ?? []).filter((v) => typeof v === "string").flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);
  for (const segment of splitShell(String(command))) {
    const args = agdArgs(tokenize(segment));
    if (!args) continue;
    const { positionals, flags } = agdArguments(args);
    if (positionals[0] !== "preflight" || flags.help) continue;
    const request = positionals.slice(1).join(" ").trim();
    if (preflightWords(request) < PREFLIGHT_MIN_WORDS) continue;
    return { request, paths: list(flags.paths).map((p) => p.replace(/\\/g, "/").replace(/^\.\//, "")), ids: list(flags.ids) };
  }
  return null;
}

/** True when the command runs a real `agd preflight` (the agent consulted the baseline before editing). */
export function runsPreflight(command) {
  return preflightDeclaration(command) !== null;
}

const SESSION_SHELL_API = /\/api\/session\/[^\s/]+\/shell/;

/** One argument as the human types it after "!agd": quoted when the shell would split or expand it. */
const shellArg = (a) => (/^[\w./:=,@%+-]+$/.test(a) ? a : `"${a.replace(/(["\\$`])/g, "\\$1")}"`);

/** The arguments without --by (an agent's "--by agent" is not what the human closes with). */
const withoutBy = (args) => args.filter((a, i) => !(a === "--by" || a.startsWith("--by=") || (args[i - 1] === "--by" && !a.startsWith("--"))));

/**
 * The denial of a human-only command, with the command the human types: the original arguments when the command
 * was read directly (`args`), the positionals when it was found inside another command (its quoting is lost there).
 */
const humanCommand = (positionals, closeProblems = null, args = positionals) =>
  DENY(
    "AGD_HUMAN_COMMAND",
    closeProblems
      ? `AGD: you may close ${positionals[2] ?? "a change request"} yourself only with every criterion met and proved by a replay: ` +
          `node ${PATHS.vendoredCli} change close <CR> --by ${AGENT_ACTOR} --met all --replay "AC-1=<args>" … (one --replay per criterion, direct form, not wrapped). ` +
          `Missing: ${closeProblems.join("; ")}. Otherwise ask the human to close: !agd ${withoutBy(args).map(shellArg).join(" ")}`
      : `AGD: "agd ${positionals.slice(0, 3).join(" ")}" is a human-only command (approvals, design windows, promotion, closes, installs, upgrades, model profiles, CI imports, the metrics baseline), ` +
          `also when wrapped in another command or quoted in its text. Do not run it: ask the user to type it in OpenCode's shell mode: !agd ${args.map(shellArg).join(" ")}`,
  );

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The command with every mention of the feature map directory replaced by a neutral word: writing there is
 * routine agent work, so its "docs/" prefix must not trip the baseline check. A mention followed by ".." (an
 * escape back into the baseline) is kept, and a map placed under a human-only path is never hidden.
 */
function withoutFeatureMap(gov, command) {
  let text = command;
  for (const glob of nonNormativeGlobs(gov)) {
    const dir = literalPrefix(glob).replace(/\/$/, "");
    if (!dir || matchAny(`${dir}/entry.md`, gov.human_only_paths ?? [])) continue;
    for (const variant of [dir, dir.replace(/\//g, "\\")]) {
      text = text.replace(new RegExp(`${escapeRe(variant)}(?=[\\\\/\\s"'\`]|$)(?![^\\s"'\`;&|]*\\.\\.)`, "g"), " feature-map ");
    }
  }
  return text;
}

/**
 * The command without the messages of its `git commit` segments: a message writes no file, and a conventional
 * "docs: …" subject must not read as a mention of docs/.
 */
function withoutCommitMessages(command) {
  let text = command;
  for (const segment of splitShell(command)) {
    const tokens = stripEnvAssignments(tokenize(segment));
    if (!/^git(\.exe)?$/i.test(tokens[0] ?? "") || !tokens.includes("commit")) continue;
    // Only inert messages are dropped: a double-quoted or bare message with `$` or a backtick can run a command
    // substitution, so it stays in the text the protected-path check scans.
    text = text.split(segment).join(segment.replace(/(^|\s)(?:-m|--message)(?:=|\s+)(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s"']+)/g,
      (match, lead) => {
        const singleQuoted = /(?:-m|--message)(?:=|\s+)'/.test(match);
        return !singleQuoted && /[$`]/.test(match) ? match : lead;
      }));
  }
  return text;
}

/** Decide whether an agent may run a shell command. */
export function evaluateShell(gov, command, _ctx = {}) {
  if (SESSION_SHELL_API.test(command)) {
    return DENY("AGD_HUMAN_COMMAND", "AGD: agents may not drive OpenCode's session shell API; that channel is for the human (`!` shell mode).");
  }
  const design = mayEditBaseline(gov, _ctx);
  // Run directly, an agd command must be one agents may run (an unknown subcommand is denied too). The one
  // exception is an agent close with full replay proof (agentCloseDenial), and only in this direct form.
  let rest = command;
  const nested = [];
  for (const segment of splitShell(command)) {
    const args = agdArgs(tokenize(segment));
    if (!args) continue;
    const { kind, positionals } = classifyAgd(args, { design });
    if (kind === "agent") continue;
    if (positionals[0] !== "change" || positionals[1] !== "close") return humanCommand(positionals, null, args);
    const problems = agentCloseDenial(gov, positionals, agdArguments(args).flags, _ctx);
    if (problems) return humanCommand(positionals, problems, args);
    // The allowed close is not scanned again below, but what its arguments hide (a $(…) in a quoted replay) is.
    rest = rest.split(segment).join(" ");
    nested.push(...findAgdInvocations(segment).slice(1));
  }
  // Anywhere else in the command (a wrapper, a quoted script, a JSON payload): the same classifier.
  for (const args of [...findAgdInvocations(rest), ...nested]) {
    const { kind, positionals } = classifyAgd(args, { design });
    if (kind === "human") return humanCommand(positionals);
  }
  // runtime.shell_guard: false switches off the path protection below, never the human-only commands above.
  if (gov.runtime?.shell_guard === false) return PASS;
  // The vendored CLI lives under .engineering/ but invoking it is governed above, not a write.
  const scanned = withoutCommitMessages(withoutFeatureMap(gov, command.split(PATHS.vendoredCli).join(" agd ")));
  // Directory prefixes without the trailing slash also catch `cd docs/architecture && …`.
  const guarded = mayEditBaseline(gov, _ctx) ? gov.human_only_paths : [...gov.human_only_paths, ...gov.normative_paths];
  const prefixes = guarded.map((g) => literalPrefix(g).replace(/\/$/, "")).filter((p) => p.length > 1);
  const mentioned = prefixes.filter((p) => scanned.includes(p));
  if (!mentioned.length) return PASS;
  // Fail closed: once a protected path is mentioned, every segment must be read-only.
  // A command substitution outside single quotes ("$(…)" or backticks) runs a command whatever the outer one is,
  // so a segment holding one is never read-only.
  const substitutes = (s) => /\$\(|`/.test(s.replace(/'[^']*'/g, ""));
  const writing = splitShell(scanned).filter((s) => substitutes(s) || !segmentIsReadOnly(s, prefixes));
  if (!writing.length) return PASS;
  return DENY(
    "AGD_SHELL_PROTECTED",
    `AGD: shell command would modify protected paths (${mentioned.join(", ")}). ` +
      `The baseline (docs/) is changed only inside a change request's design window or by design agents; approvals and governance files are human-only.`,
  );
}

// ---------------------------------------------------------------------------
// Protected trees around shell calls (explicit I/O; used by the guard plugin)
//
// The shell policy above only sees the text of a command. A script, `git apply` or a glob can still change
// protected files, so the guard snapshots them before every agent shell call and compares afterwards.
// Only the trees named by the normative and human-only globs are walked; agd's own local state
// (.engineering/local: logs, preflight and window state the CLI and the guard update) is left out.
// ---------------------------------------------------------------------------

const statKey = (st) => `${st.size}:${st.mtimeMs}:${st.ctimeMs}`;

/** Every file under the normative and human-only paths: Map of repository-relative path -> fs.Stats. */
export function protectedFiles(root, gov) {
  const globs = [...(gov.normative_paths ?? []), ...(gov.human_only_paths ?? [])];
  const files = new Map();
  const walked = new Set();
  const visit = (rel) => {
    let st;
    try {
      st = lstatSync(path.join(root, rel));
    } catch {
      return;
    }
    if (st.isDirectory()) {
      if (walked.has(rel) || rel === PATHS.local || /(^|\/)(\.git|node_modules)$/.test(rel)) return;
      walked.add(rel);
      for (const entry of readdirSync(path.join(root, rel))) visit(`${rel}/${entry}`);
    } else if (st.isFile() && (matchAny(rel, gov.human_only_paths ?? []) || isNormativePath(gov, rel))) files.set(rel, st);
  };
  for (const glob of globs) {
    const prefix = literalPrefix(glob);
    const base = prefix === glob ? prefix : prefix.endsWith("/") ? prefix.slice(0, -1) : path.posix.dirname(prefix);
    // A glob with no literal directory ("**/*.key") would mean walking the whole repository: not snapshotted.
    if (base && base !== ".") visit(base);
  }
  return files;
}

/**
 * Content of every protected file, in memory: { files: Map(path -> { key, content }), skipped: [paths] }.
 * `cache` (path -> entry) carries the content between calls, so an unchanged file costs one stat.
 * Files over `maxFileBytes`, or past `maxTotalBytes` in total, keep no content (`skipped`): a change to
 * them is still noticed, but cannot be restored.
 */
export function snapshotProtected(root, gov, cache = new Map(), { maxFileBytes = 1048576, maxTotalBytes = 64 * 1048576 } = {}) {
  const files = new Map();
  const skipped = [];
  let total = 0;
  for (const [rel, st] of protectedFiles(root, gov)) {
    const key = statKey(st);
    let entry = cache.get(rel);
    if (!entry || entry.key !== key || (entry.content === null && st.size <= maxFileBytes)) {
      let content = null;
      if (st.size <= maxFileBytes && total + st.size <= maxTotalBytes) {
        try {
          content = readFileSync(path.join(root, rel));
        } catch {
          content = null;
        }
      }
      entry = { key, content };
      cache.set(rel, entry);
    }
    if (entry.content) total += entry.content.length;
    else skipped.push(rel);
    files.set(rel, entry);
  }
  for (const rel of [...cache.keys()]) if (!files.has(rel)) cache.delete(rel);
  return { files, skipped };
}

/** What differs from a snapshot now: { changed, deleted, created } (sorted repository-relative paths). */
export function changedProtected(root, gov, snapshot) {
  const now = protectedFiles(root, gov);
  const changed = [];
  const deleted = [];
  for (const [rel, entry] of snapshot.files) {
    const st = now.get(rel);
    if (!st) deleted.push(rel);
    else if (statKey(st) !== entry.key) {
      let same = false;
      try {
        same = entry.content !== null && readFileSync(path.join(root, rel)).equals(entry.content);
      } catch {
        same = false;
      }
      if (!same) changed.push(rel);
    }
  }
  const created = [...now.keys()].filter((rel) => !snapshot.files.has(rel));
  return { changed: changed.sort(), deleted: deleted.sort(), created: created.sort() };
}

/**
 * Put changed and deleted files back to their snapshot content and take created files out of the tree.
 * Nothing is destroyed: what was in the tree is moved under `keepDir` (same relative paths).
 * Returns { restored, removed, unrestorable } (sorted).
 */
export function restoreProtected(root, snapshot, { changed = [], deleted = [], created = [] }, keepDir) {
  const restored = [];
  const removed = [];
  const unrestorable = [];
  const keep = (rel) => {
    const dest = path.join(keepDir, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    try {
      renameSync(path.join(root, rel), dest);
    } catch {
      writeFileSync(dest, readFileSync(path.join(root, rel))); // another volume, or the file is open
      rmSync(path.join(root, rel), { force: true });
    }
  };
  for (const rel of [...changed, ...deleted]) {
    const entry = snapshot.files.get(rel);
    const file = path.join(root, rel);
    try {
      if (!entry?.content) throw new Error("no content kept");
      if (existsSync(file)) keep(rel);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, entry.content);
      snapshot.files.set(rel, { key: statKey(lstatSync(file)), content: entry.content });
      restored.push(rel);
    } catch {
      unrestorable.push(rel);
    }
  }
  for (const rel of created) {
    try {
      keep(rel);
      removed.push(rel);
      // Directories the command created and that are now empty go too.
      for (let dir = path.posix.dirname(rel); dir && dir !== "."; dir = path.posix.dirname(dir)) rmdirSync(path.join(root, dir));
    } catch {
      if (!removed.includes(rel)) unrestorable.push(rel);
    }
  }
  return { restored: restored.sort(), removed: removed.sort(), unrestorable: unrestorable.sort() };
}

/**
 * The files (repository-relative) whose working-tree state is exactly what Git has committed at HEAD: same
 * blob, or absent in both. A file absent in both counts only when `previousHead` (the commit HEAD was at
 * before) had it: then history removed it; otherwise Git never tracked it and its deletion is an edit.
 * Empty when Git is unavailable, `root` is not in a repository or it has no commit, so callers fall back to
 * treating every change as an edit.
 */
export function committedAtHead(root, files, { previousHead = null } = {}) {
  const same = new Set();
  const blobsAt = (ref, batch) => {
    const tree = git(root, ["ls-tree", "-r", "-z", ref, "--", ...batch], { allowFail: true });
    return tree === null ? null : new Map(tree.split("\0").filter(Boolean).map((line) => [line.slice(line.indexOf("\t") + 1), line.split(/\s+/)[2]]));
  };
  for (let i = 0; i < files.length; i += 100) {
    const batch = files.slice(i, i + 100);
    const blobs = blobsAt("HEAD", batch);
    if (blobs === null) return new Set();
    const gone = batch.filter((rel) => !blobs.has(rel) && !existsSync(path.join(root, rel)));
    const tracked = gone.length && previousHead ? (blobsAt(previousHead, gone) ?? new Map()) : new Map();
    for (const rel of gone) if (!tracked.has(rel)) blobs.set(rel, "untracked"); // never equals "absent now"
    const present = batch.filter((rel) => existsSync(path.join(root, rel)));
    // `hash-object` applies the path's clean filters (line endings), like `git add` would.
    const hashes = present.length ? git(root, ["hash-object", "--", ...present], { allowFail: true }) : "";
    if (hashes === null) return new Set();
    const now = new Map(hashes.split("\n").filter(Boolean).map((sha, n) => [present[n], sha.trim()]));
    for (const rel of batch) if ((blobs.get(rel) ?? null) === (now.get(rel) ?? null)) same.add(rel);
  }
  return same;
}
