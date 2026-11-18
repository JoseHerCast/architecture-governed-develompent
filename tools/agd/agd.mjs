#!/usr/bin/env node
// agd — Architecture-Governed Development for OpenCode + Gentle AI + Engram.
// Zero dependencies; Node >= 22. Vendored into projects at .engineering/agd/.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PATHS, loadBaseline, loadGovernance, loadModels } from "./lib/config.mjs";
import { buildIndex } from "./lib/docs.mjs";
import {
  activeChange,
  approveChange,
  changeDiff,
  changeDigest,
  closeChange,
  closeDesignWindow,
  createChange,
  criteriaFromInput,
  designWindow,
  draftAdr,
  draftFile,
  findChange,
  listChanges,
  openDesignWindow,
  promoteChange,
  rebaseChange,
  rejectChange,
  renderDigest,
  startChange,
  stopChange,
  uncommittedWarning,
} from "./lib/changes.mjs";
import { bmadStatus, importBmad, installBmad, pruneBmad, bmadConfig } from "./lib/bmad.mjs";
import { renderContext, renderPreflight } from "./lib/context.mjs";
import { renderPlan } from "./lib/plan.mjs";
import { checkFiles, formatViolation } from "./lib/archrules.mjs";
import { assessDocumentation, renderAssessment } from "./lib/docsplan.mjs";
import { userName } from "./lib/git.mjs";
import { AGENT_ACTOR, BOOLEAN_FLAGS, PREFLIGHT_MIN_WORDS, classifyAgd, preflightWords } from "./lib/policy.mjs";
import { availableModels, checkModels, effectiveModelRows, readRoutingLog, renderSummary, summarize } from "./lib/routing.mjs";
import { gardenReport, renderGarden } from "./lib/garden.mjs";
import { metricsReport, renderMetrics, renderMetricsMarkdown, renderPending } from "./lib/report.mjs";
import { writeBaselineMetrics } from "./lib/baseline-metrics.mjs";
import { closeCommitPaths, importCiAtClose, writeChangeMetrics } from "./lib/metrics.mjs";
import { checkRuleFixtures } from "./lib/rulefixtures.mjs";
import { importCiRuns } from "./lib/ci.mjs";
import { USAGE_GROUPS, readUsageLog, renderUsage, summarizeUsage } from "./lib/usage.mjs";
import { limitRows, limitsFile, readLimits, renderLimits } from "./lib/limits.mjs";
import { FAMILY_LABELS, activeProfileName, checkProfiles, fallbackSettings, hasProfiles, primaryFamily, seedProfiles } from "./lib/profiles.mjs";
import { configureProject, doctorProject, harnessRoot, initProject, upgradeProject } from "./lib/scaffold.mjs";
import { liveProjects, listProjects, registerProject, registryFile } from "./lib/registry.mjs";
import { doctorStack, executeInstall, installExtras, loadStack, opencodeConfigDir, opencodeDebugAgents, planInstall, refreshSkillRegistry, which } from "./lib/stack.mjs";
import { UPDATABLE, applyPlan, planUpdate, rollbackLock, writeLock } from "./lib/update.mjs";
import { AGD_VERSION, AgdError, findProjectRoot, nowIso, readJsonc, requireProjectRoot, spawnPortable, writeJson } from "./lib/util.mjs";
import { promoteWarnings, runVerification, verifyDiff, verifyProject } from "./lib/verify.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * Human-only commands leave a stamp in the project's local state while they run. The guard reads it after
 * an agent's shell call: files such a command wrote meanwhile (an approval typed in another terminal) are
 * the human's and are not restored. An agent close ("change close --by agent", allowed by the guard only with
 * full replay proof) is stamped as the agent's, with its CR: the guard then keeps that CR's files only.
 */
function stampHumanCommand(root, command, extra = {}) {
  try {
    if (root && existsSync(path.join(root, PATHS.governance))) writeJson(path.join(root, PATHS.cliActivity), { at: nowIso(), command, ...extra });
  } catch {
    // the stamp is a courtesy to the guard; the command itself must not fail for it
  }
}

export function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const key = (eq === -1 ? a.slice(2) : a.slice(2, eq));
      let value;
      if (eq !== -1) value = a.slice(eq + 1);
      else if (BOOLEAN_FLAGS.has(key)) value = true;
      else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) value = argv[++i];
      else value = true;
      if (key in flags && !BOOLEAN_FLAGS.has(key)) flags[key] = [flags[key]].flat().concat(value);
      else flags[key] = value;
    } else if (a === "-h") flags.help = true;
    else if (a === "-C" && i + 1 < argv.length) flags.cwd = argv[++i]; // alias of --cwd <dir>
    else positionals.push(a);
  }
  return { positionals, flags };
}

/** --met / --waived: a comma list of criterion IDs; a bare flag states nothing. */
const stated = (v) => (v === true ? [] : list(v));
const list = (v) => [v ?? []].flat().flatMap((x) => String(x).split(",")).map((x) => x.trim()).filter(Boolean);
/** --evidence / --reason / --replay: repeatable, each value whole (commas are part of the text). */
const entries = (v) => [v ?? []].flat().filter((x) => x !== true).map(String);

export const HELP = `agd ${AGD_VERSION} — Architecture-Governed Development

Global options:
  --cwd <dir>, -C <dir>                  The project to act on instead of the current directory (project
                                         commands and doctor)
  --help, -h                             This text (also: agd help)
  --json                                 Machine-readable output, on the commands that list it

Machine setup (run from the harness clone):
  install [--dry-run] [--components a,b] [--setup-gentle-ai] [--method auto|release|go] [--bin-dir <dir>] [--force]
                                         Install the pinned stack; write the agd launcher into the bin
                                         directory; add the agd-models TUI plugin to OpenCode's global cli.json
                                         (tui.json when only that exists; a file with comments is first copied
                                         to <file>.bak-<timestamp>). --dry-run lists every step and every file
                                         with its path and changes nothing. --force continues past problems
  doctor  [--deep]                       Versions vs stack.lock.json, SDK, PATH; in a project: managed files,
                                         guard plugin and generated OpenCode config unchanged, uv when BMAD is
                                         installed. --deep also asks OpenCode which policy agents it loads
  init    <dir> [--name N] [--owner @u] [--no-bmad] [--no-skill-registry] [--force] [--in-harness]
                                         Add governance to a project (never overwrites your files) and add it
                                         to the machine registry. Installs BMAD unless --no-bmad, then runs
                                         "gentle-ai skill-registry refresh" unless --no-skill-registry.
                                         --force replaces managed files you modified; --in-harness allows a
                                         directory inside the harness clone
  upgrade [dir] [--force]                Refresh managed files (skips files you modified)
  update  --check | --dry-run [components]   Show newer versions of OpenCode, Gentle AI, Engram, BMAD and the
                                         Langfuse plugin; changes nothing (--check is an alias of --dry-run)
  update  [components] [--to X.Y.Z] [--allow-major] [--all-projects | --projects a,b] [--self] [--force]
          [--no-install] [--no-sync]     Pin new versions (with checksums), install them, gentle-ai sync,
                                         refresh projects. --rollback restores the previous lock. --self pulls
                                         the harness clone, then installs exactly its lock (--locked: install
                                         the lock as it is, no version discovery). --no-install only pins;
                                         --no-sync skips gentle-ai sync
  projects [add <dir>]                   Governed projects registered on this machine

Project (run anywhere inside a governed repo; also: node .engineering/agd/agd.mjs ...):
  status  [--json]                       Baseline, active change, open change requests, routing mode
  verify  [--strict] [--json]            Baseline consistency + change requests + model policy. --strict turns
                                         warnings into errors, except the codes in ci.tolerated_warnings
  verify  --diff <base> [--cr CR-0001] [--strict]   CI change-control gate for a branch/PR (strict: also the
                                         diff's warnings, with the tolerated list of the base ref)
  verify  --checks [--diff <base>]       Run ci.verification_command from the project root (with --diff: the
                                         command of the base ref); a non-zero exit is VERIFICATION_FAILED.
                                         First, each fixture in .engineering/rule-fixtures/*.json must still be
                                         flagged by its architecture rule: RULE_FIXTURE_NOT_CAUGHT,
                                         RULE_FIXTURE_UNKNOWN_RULE, RULE_FIXTURE_INVALID
  context <IDs...> [--search q] [--paths p] [--depth 1] [--all] [--max-chars N]
                                         Baseline items by ID, search or code path. --all includes superseded
                                         and deprecated items; --max-chars caps the output
  preflight "<request>" [--paths p] [--ids a,b]
                                         A request of fewer than 3 words does not unlock
                                         editing (the CLI warns)
  plan <CR>                              Work order of an approved change request: scope, each acceptance
                                         criterion (CR-XXXX/AC-n) with its governing IDs, components and code
                                         paths, architecture rules, required checks. With a feature map
                                         (verification.feature_map_dir) or a control CLI, each criterion also
                                         gets the "Driving it" recipe of its user journeys, verbatim. Trust:
                                         the level of each component the scope reaches (parallel, solo,
                                         restricted) and "Parallel delegation: allowed | not allowed".
                                         Deterministic, read-only
  arch check [files...]                  Executable architecture rules (docs/architecture/rules.json)
  garden  [--since 30d|2026-10-01] [--component <name>] [--json]
                                         Where agents fail, per component: guard denials, restored files,
                                         --ack approvals, waived criteria, except entries, reverts, lint
                                         suppressions and failed CI runs (agd ci import), with a weighted score and the correction each finding
                                         suggests; trust and level per component (repository data only) and
                                         the narrowing steps for restricted ones. Rules: for each rule a
                                         baseline acceptance added, the score of its components in equal
                                         windows before and after (effective, no change, worse, too early;
                                         garden.rule_window_days, rule_min_days, rule_min_events). An
                                         architecture-rule finding suggests a regression fixture. Read-only;
                                         local logs count only on this machine
  garden  --fixture <component>          Print only the fixture skeleton of that component's architecture-
                                         rule finding, to redirect into .engineering/rule-fixtures/<name>.json
                                         (human-only) once the rule is accepted
  metrics [--since 30d|2026-10-01] [--json|--markdown|--pending]
                                         The pilot in decisions, from repository data only (archived change
                                         requests and their metrics.json, ci-results.json, baseline history,
                                         trust, garden's repository signals): the same on every clone.
                                         Decisions first (components that may run in parallel or are
                                         restricted, rules to keep or remove, trends of days and cost per
                                         feature/patch), or "not enough data yet" below trust.min_crs; then
                                         delivery (waiting for the human vs building), cost, quality and the
                                         trend against the previous period of the same length, and "Before
                                         agd" (Git history before agd vs this period, from the adoption
                                         commit when the period starts earlier) when
                                         .engineering/baseline-metrics.json exists. --markdown: for a GitHub job
                                         summary (the workflow publishes it on pushes to the default branch).
                                         --pending: only the decisions waiting for the human, at most 5 lines,
                                         nothing when there are none (the guard shows them to the agd agent at
                                         session start). Read-only
  metrics --baseline [--force]           (human only) Record the pre-agd baseline from Git history (the 90
                                         days before the commit that added .engineering/governance.json):
                                         commits per week, revert and fix shares, median files per commit, in
                                         .engineering/baseline-metrics.json. Only when absent (agd init and
                                         agd upgrade write it); --force recomputes it
  ci import [--file <path>|-]           (human only) Merge the JSON of "gh run list --json databaseId,
                                         headBranch,headSha,conclusion,name,createdAt,event" (stdin by
                                         default) into .engineering/ci-results.json (human-only, deduplicated
                                         by run id). Each run is attributed to a change request by its branch
                                         (change_control.branch_pattern), then by the Change-Request trailer
                                         of its head commit. Failed runs feed agd garden (ci_failed) and trust
                                         (a change request with a failed run is not clean). Invalid input:
                                         CI_IMPORT_INVALID
  docs [assess] [--expect has_ui,has_api,…] [--json]
                                         Documentation happy path: level, what is missing and why
                                         ("docs assess" is the same command)
  docs new <key> [--force]               Create a document from its template (inside a design window, or design
                                         agents). --force replaces an existing one
  configure [--force]                    Regenerate .opencode/opencode.jsonc, .claude/settings.json, AGENTS.md block

Change requests:
  change new "<title>" [--type feature|structural|patch] [--affects IDs] [--introduces IDs]
             [--risk low|medium|high] [--author NAME]   risk defaults to medium, author to "agent"; --title
                                         "<title>" is the same as the positional title
             [--scope "src/billing/**,tests/billing/**"]   Paths the CR authorizes for implementation
             [--criteria "FR-3,BR-2: one testable statement"]   Acceptance criterion; repeat the flag or
                                         separate several with ";". Written as "- AC-n [FR-3, BR-2]: text"
                                         (required to approve a feature or structural CR)
  change design <CR> | --close          (human only) open the design window: the agent edits docs/ for this CR
  change digest <CR>                     What approving would accept: IDs added/changed/rewritten, rule and
                                         except changes, files. Read-only; attention items need --ack
  change diff <CR>                       The text behind the digest: a diff of the normative files the approval
                                         would accept, against the point where this branch left the default
                                         branch (main or master, found by agd). Read-only
  change approve <CR> [--by NAME] [--ack] [--note TEXT]   (human only) accept the window's edits; --ack
                                         acknowledges the attention items of the digest (rewritten or retitled
                                         items, removed or changed rules, added except). --by defaults to git
                                         user.name; --note is recorded in the change request
  change reject  <CR> [--by NAME] [--reason TEXT]   (human only)
  change list [--state proposed|approved|archived] [--json]
  change show <CR> [--json] | rebase <CR>
  Alternative without a design window (never mixed with one):
  change draft <CR> <normative-file>     Copy a baseline file into the CR's drafts/ for editing
  change adr <CR> "<title>" [--supersedes ADR-0002]
  change promote <CR> [--by NAME] [--ack]   (human only) drafts → baseline, version bump
  change start <CR> | stop               (human only) mark the change being implemented
  change close <CR> [--status implemented|withdrawn] [--met all|AC-1,AC-2] [--waived AC-3] [--note TEXT]
          [--replay "AC-1=<args>"] [--evidence "AC-1=<command or file>: <result>"] [--reason "AC-3=<why>"]
                                         (human only) implemented: every acceptance criterion stated as met
                                         or waived. --replay (repeatable) runs <verification.control_cli>
                                         <args> without a shell before archiving and refuses on a non-zero
                                         exit (CR_REPLAY_FAILED); CI replays it with the base ref's control
                                         CLI. --evidence (repeatable) records how a met criterion was
                                         proved; --reason (repeatable) why one was waived (without "AC-n=":
                                         every waived criterion). Evidence (a replay counts) and reasons are
                                         required for each one when verification.require_evidence is true.
                                         --by agent: an agent close, allowed only with every criterion met
                                         (none waived) and one --replay each, while
                                         change_control.agent_close is true (CR_AGENT_CLOSE_REFUSED);
                                         refused too while files outside changes/ are uncommitted (commit
                                         the implementation first); recorded as closed_by: agent. A human
                                         close over uncommitted files warns
                                         Every close then imports the CI runs of the CR's branch ("gh run
                                         list", 20 s at most; ci.import_at_close) into
                                         .engineering/ci-results.json, or notes CI_IMPORT_SKIPPED with the
                                         manual command, and writes metrics.json in the archived CR folder:
                                         tokens, cost by model, mistakes by signal, replays, timings and CI
                                         runs from this machine's logs (lines carry branch and cr). It prints
                                         the git add line of the close commit

BMAD (discovery & design skills, implementation skills removed):
  bmad install [--force] [--dry-run] [--no-skill-registry]
                                         Install/update the pinned BMAD into this project, then run
                                         "gentle-ai skill-registry refresh" unless --no-skill-registry
  bmad status | prune
  bmad import <CR> [--from _bmad-output] Freeze BMAD artifacts into a change request (inputs/bmad/)

Models:
  models check [--json]                  Are the policy's models reachable in this OpenCode? (read-only)
  models profile [name]                  List the model profiles, or switch the active one (human)
  models profiles init                   Add profiles + fallback chains to an existing models.json (human)
  models show [--all]                    Effective model per agent as OpenCode resolves it (read-only); --all
                                         also lists agents outside the policy
  routing report [--since 7d] [--json]   What actually ran: compliance per agent
  usage [--since 7d] [--group-by model|agent|role|day|session] [--json]
                                         Tokens and cost per model (also in OpenCode's sidebar); on this
                                         command --by is an alias of --group-by
  limits [--discover] [--json]           Subscription limits seen (5-hour and weekly windows per provider)

Environment variables:
  AGD_HOME            Directory of the machine registry (projects.json). Default: %APPDATA%\\agd on Windows,
                      $XDG_CONFIG_HOME/agd or ~/.config/agd elsewhere
  AGD_STATE_DIR       Directory of the subscription limits state (limits.json). Default: %LOCALAPPDATA%\\agd
                      on Windows, $XDG_STATE_HOME/agd or ~/.local/state/agd elsewhere
  AGD_BIN_DIR         Directory for installed binaries and the agd launcher (install, update, doctor); the
                      install flag for one run is --bin-dir
  AGD_BASE            Base ref of "verify --diff" when the flag carries no value
  AGD_PR_TEXT         Pull request title and body: "verify --diff" looks for the change request reference there
  AGD_BRANCH          Branch name for "verify --diff" when Git cannot tell it (detached HEAD in CI)
  AGD_GUARD_QUIET     1 = the guard plugin appends nothing to its audit logs (.engineering/local/*.jsonl);
                      every rule is still enforced. agd sets it on the OpenCode it spawns for "models check",
                      "models show" and "doctor --deep", so those commands write nothing. Do not set it for
                      a working session
  OPENCODE_CONFIG_DIR, XDG_CONFIG_HOME   Where OpenCode's global configuration is looked for
  Host test (npm run test:host): AGD_HOST_TEST=1 enables it (the launcher sets it), AGD_OPENCODE_BIN names
                      the OpenCode executable, AGD_DEBUG=1 prints OpenCode's logs, AGD_KEEP=1 keeps the
                      temporary project
`;

function out(text) {
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

function printReport(report, json) {
  if (json) {
    out(JSON.stringify({ ok: report.ok, errors: report.errors, warnings: report.warnings, notes: report.notes }, null, 2));
    return;
  }
  for (const n of report.notes) out(`ℹ ${n.message}`);
  for (const w of report.warnings) out(`⚠ ${w.code}: ${w.message}`);
  for (const e of report.errors) out(`✗ ${e.code}: ${e.message}`);
  out(report.ok ? `✓ verify passed (${report.warnings.length} warning(s))` : `✗ verify failed: ${report.errors.length} error(s), ${report.warnings.length} warning(s)`);
}

function humanName(root, flags) {
  const by = flags.by && flags.by !== true ? String(flags.by) : userName(root);
  if (!by) throw new AgdError("Pass --by <name> (no git user.name configured)");
  return by;
}

function stackFile() {
  const h = harnessRoot();
  if (h) return path.join(h, "stack.lock.json");
  const vendored = path.join(HERE, "stack.lock.json");
  if (existsSync(vendored)) return vendored;
  throw new AgdError("stack.lock.json not found");
}

function printActions(actions) {
  const icon = { created: "+", seeded: "+", updated: "~", removed: "-", "skipped-modified": "!", "skipped-unmanaged": "!" };
  for (const a of actions) out(`${icon[a.kind] ?? "·"} ${a.kind.padEnd(17)} ${a.path}`);
  const skipped = actions.filter((a) => a.kind.startsWith("skipped"));
  if (skipped.length) out(`\n${skipped.length} file(s) skipped because they were modified locally or not created by agd. Review them, then re-run with --force to replace.`);
}

async function main(argv) {
  const { positionals, flags } = parseArgs(argv);
  const [cmd, sub, ...rest] = positionals;
  if (!cmd || flags.help || cmd === "help") return out(HELP);
  if (cmd === "version" || cmd === "--version") return out(AGD_VERSION);
  if (classifyAgd(argv, { design: true }).kind === "human") {
    const agentClose = cmd === "change" && sub === "close" && String(flags.by ?? "").trim().toLowerCase() === AGENT_ACTOR;
    const extra = agentClose ? { actor: AGENT_ACTOR, cr: String(rest[0] ?? "") } : {};
    const stamp = () => stampHumanCommand(findProjectRoot(typeof flags.cwd === "string" ? flags.cwd : undefined), positionals.slice(0, 2).join(" "), extra);
    stamp();
    process.once("exit", stamp); // long commands are stamped again when they end
  }

  switch (cmd) {
    case "install": {
      const stack = loadStack(stackFile());
      const plan = planInstall(stack, {
        components: flags.components ? list(flags.components) : undefined,
        setupGentle: Boolean(flags["setup-gentle-ai"]),
        method: flags.method ?? "auto",
        binDir: flags["bin-dir"],
      });
      out(`Stack ${stack.stack_version} on ${plan.platform.key} → binaries in ${plan.binDir}`);
      for (const p of plan.problems) out(`✗ ${p}`);
      if (plan.problems.length && !flags.force) throw new AgdError("Fix the problems above (or pass --force to continue anyway).");
      executeInstall(plan, { dryRun: Boolean(flags["dry-run"]), log: out });
      // The launcher and the edit of the user's global OpenCode config: named by the dry run, made by the real one.
      if (harnessRoot()) {
        installExtras({ binDir: plan.binDir, harness: harnessRoot(), configDir: which("opencode") ? opencodeConfigDir() : null, dryRun: Boolean(flags["dry-run"]), log: out });
      }
      if (!plan.binOnPath) {
        out(
          process.platform === "win32"
            ? `\n⚠ Put ${plan.binDir} FIRST in your user PATH (so it wins over older engram/gentle-ai copies). In PowerShell:\n  [Environment]::SetEnvironmentVariable("Path", "${plan.binDir};" + [Environment]::GetEnvironmentVariable("Path", "User"), "User")\n  Avoid setx: it truncates PATH to 1024 characters. Then open a new terminal.`
            : `\n⚠ Add ${plan.binDir} to PATH, e.g.:\n  echo 'export PATH="${plan.binDir}:$PATH"' >> ~/.profile`,
        );
      }
      if (!flags["dry-run"]) {
        out(`\nNext:\n  opencode auth login openai        # ChatGPT Plus\n  opencode auth login opencode-go   # OpenCode Go\n  opencode auth login claude-agent  # Claude Pro (see docs/subscriptions.md)\n  agd doctor`);
        if (!flags["setup-gentle-ai"]) out(`  agd install --components gentle-ai --setup-gentle-ai   # configure Gentle AI for OpenCode`);
      }
      return;
    }
    case "doctor": {
      const stack = loadStack(stackFile());
      const checks = doctorStack(stack);
      const root = (() => {
        try {
          return requireProjectRoot(flags.cwd);
        } catch {
          return null;
        }
      })();
      if (root) {
        const lockFile = path.join(root, PATHS.lock);
        const lock = existsSync(lockFile) ? readJsonc(lockFile) : null;
        checks.push({ status: lock ? (lock.agd_version === AGD_VERSION ? "pass" : "warn") : "fail", name: "project", message: lock ? `governed project ${root} (agd ${lock.agd_version}, stack ${lock.stack_version})` : `${root} has no ${PATHS.lock}: run agd upgrade` });
        for (const f of [".opencode/opencode.jsonc", ".opencode/plugins/agd-guard.js", PATHS.policy, PATHS.vendoredCli]) {
          checks.push({ status: existsSync(path.join(root, f)) ? "pass" : "fail", name: "project-file", message: f });
        }
        checks.push(...doctorProject(root, { hasUv: () => Boolean(which("uv")) }));
        if (flags.deep) {
          try {
            const agents = opencodeDebugAgents(root);
            const ids = new Set(agents.map((a) => a.id));
            const models = loadModels(root);
            const missing = Object.keys(models.agents ?? {}).filter((a) => !ids.has(a));
            checks.push({ status: missing.length ? "warn" : "pass", name: "agents", message: missing.length ? `policy agents not loaded by OpenCode: ${missing.join(", ")}` : `all ${Object.keys(models.agents ?? {}).length} policy agents are loaded` });
          } catch (error) {
            checks.push({ status: "warn", name: "agents", message: `could not run "opencode debug agents": ${error.message.split("\n")[0]}` });
          }
        }
      }
      const icon = { pass: "✓", warn: "⚠", fail: "✗" };
      for (const c of checks) out(`${icon[c.status]} ${c.name.padEnd(20)} ${c.message}`);
      if (checks.some((c) => c.status === "fail")) process.exitCode = 1;
      return;
    }
    case "init": {
      const target = sub;
      if (!target) throw new AgdError("Usage: agd init <project-dir> [--name N] [--owner @user] [--no-bmad] [--no-skill-registry]");
      const { root, actions } = initProject(target, { name: flags.name, owners: list(flags.owner), force: Boolean(flags.force), bmad: !flags["no-bmad"], inHarness: Boolean(flags["in-harness"]) });
      printActions(actions);
      registerProject(root);
      const gov = loadGovernance(root);
      if (!flags["no-bmad"] && bmadConfig(gov).enabled) {
        out(`\nInstalling BMAD (discovery & design skills) …`);
        try {
          const r = installBmad(root, gov, { version: loadStack(stackFile()).components["bmad-method"].version, log: out });
          out(`✓ BMAD ${r.version}: ${r.removed.filter((p) => !p.endsWith(".md")).length} implementation-phase skill(s) removed so Gentle AI keeps execution`);
        } catch (error) {
          out(`⚠ BMAD was not installed (${error.message.split("\n")[0]}). Retry later with: agd bmad install`);
        }
      }
      refreshSkillRegistry(root, { skip: Boolean(flags["no-skill-registry"]), log: out });
      out(`\n✓ ${root} is now architecture-governed.`);
      out(`  Registered in ${registryFile()} (the list "agd update --all-projects" refreshes; see "agd projects").`);
      out(`Next:\n  cd ${root} && git add -A && git commit -m "chore: add agd governance"\n  opencode                               # the default agent is agd: ask it to bootstrap the baseline`);
      return;
    }
    case "update":
      return updateCommand(positionals.slice(1), flags);
    case "projects": {
      if (sub === "add") {
        const root = requireProjectRoot(rest[0] ?? process.cwd());
        registerProject(root);
        out(`✓ registered ${root}`);
        return;
      }
      const live = new Set(liveProjects());
      out(`Registry: ${registryFile()}`);
      for (const p of listProjects()) out(`  ${live.has(p) ? "✓" : "✗ (missing)"} ${p}`);
      return;
    }
    case "upgrade": {
      const target = path.resolve(sub ?? requireProjectRoot());
      stampHumanCommand(target, "upgrade");
      const { actions } = upgradeProject(target, { force: Boolean(flags.force) });
      stampHumanCommand(target, "upgrade");
      printActions(actions.length ? actions : [{ kind: "ok", path: "everything up to date" }]);
      return;
    }
    case "limits": {
      const data = readLimits();
      if (flags.json) return out(JSON.stringify({ file: limitsFile(), ...data, rows: limitRows(data) }, null, 2));
      out(renderLimits(data, { discover: Boolean(flags.discover) }));
      out(`(${limitsFile()})`);
      return;
    }
  }

  const root = requireProjectRoot(flags.cwd);
  const gov = loadGovernance(root);

  switch (cmd) {
    case "configure":
      printActions(configureProject(root, { force: Boolean(flags.force) }));
      return;
    case "status": {
      const baseline = loadBaseline(root);
      const active = activeChange(root);
      const models = loadModels(root);
      const changes = listChanges(root, gov);
      if (flags.json) {
        const w = designWindow(root);
        return out(
          JSON.stringify(
            {
              project: gov.project,
              baseline: { version: baseline.version, status: baseline.status },
              routing_mode: models.mode,
              active_change: active ? { id: active.id, title: active.title ?? null } : null,
              design_window: w ? { cr: w.cr, title: w.title ?? null, files: w.files } : null,
              changes: changes.filter((c) => c.state !== "archived").map((c) => ({ ...changeRow(c), promoted: Boolean(c.meta.promoted_at) })),
            },
            null,
            2,
          ),
        );
      }
      out(`Project ${gov.project} · baseline v${baseline.version} (${baseline.status}) · routing mode: ${models.mode}`);
      out(`Active change: ${active ? `${active.id} ${active.title ?? ""}` : "none"}`);
      const window = designWindow(root);
      out(`Design window: ${window ? `${window.cr} ${window.title ?? ""} (${window.files.length} file(s) recorded)` : "none"}`);
      for (const f of window?.files ?? []) out(`  ~ ${f}`);
      for (const state of ["proposed", "approved"]) {
        const items = changes.filter((c) => c.state === state);
        out(`${state} (${items.length}):`);
        for (const c of items) out(`  ${c.id} [${c.meta.type}] ${c.meta.title}${c.meta.promoted_at ? " · promoted" : ""}`);
      }
      return;
    }
    case "verify": {
      const strict = Boolean(flags.strict);
      const base = flags.diff === true ? process.env.AGD_BASE : flags.diff;
      if (flags.diff && !base) throw new AgdError("--diff needs a base ref (e.g. origin/main)");
      if (flags.checks) {
        // The rule fixtures (the working tree's rules must still catch the mistakes kept in .engineering/rule-fixtures/),
        // then the human-set command: the structural checks are the other "agd verify" runs of the gate.
        const fixtures = checkRuleFixtures(root, gov);
        for (const e of fixtures.errors) out(`✗ ${e.code}: ${e.message}`);
        for (const n of fixtures.notes) out(`ℹ ${n.code}: ${n.message}`);
        if (fixtures.errors.length) process.exitCode = 1;
        const v = runVerification(root, gov, { base });
        if (v.status === null) return out(`ℹ No verification command configured (ci.verification_command in ${PATHS.governance}, read from the ${v.source}); nothing to run`);
        if (v.ok) return out(`✓ verification command passed (from the ${v.source}): ${v.command}`);
        out(`✗ VERIFICATION_FAILED: the verification command (from the ${v.source}) exited with code ${v.status}${v.error ? ` (${v.error})` : ""}: ${v.command}`);
        process.exitCode = 1;
        return;
      }
      // With --diff, strict mode is applied once, to both reports, with the governance of the base ref.
      const { report } = verifyProject(root, gov, { strict: strict && !base });
      if (base) {
        const d = verifyDiff(root, gov, { base, crs: list(flags.cr), prText: process.env.AGD_PR_TEXT ?? "", branch: process.env.AGD_BRANCH || undefined });
        report.errors.push(...d.report.errors);
        report.warnings.push(...d.report.warnings);
        report.notes.push(...d.report.notes);
        if (strict) promoteWarnings(report, d.governance);
      }
      printReport(report, flags.json);
      if (!report.ok) process.exitCode = 1;
      return;
    }
    case "context": {
      const index = buildIndex(root, gov);
      const ids = [sub, ...rest].filter(Boolean).flatMap((x) => x.split(","));
      if (!ids.length && !flags.search && !flags.paths) throw new AgdError('Usage: agd context <IDs...> | --search "terms" | --paths file1,file2');
      out(
        renderContext(root, gov, index, {
          ids,
          query: flags.search ? String(flags.search) : "",
          paths: list(flags.paths),
          depth: flags.depth !== undefined ? Number(flags.depth) : 1,
          includeInactive: Boolean(flags.all),
          maxChars: flags["max-chars"] ? Number(flags["max-chars"]) : undefined,
        }),
      );
      return;
    }
    case "preflight": {
      const request = [sub, ...rest].filter(Boolean).join(" ");
      if (!request) throw new AgdError('Usage: agd preflight "<request>" [--paths a,b]');
      out(renderPreflight(root, gov, buildIndex(root, gov), { request, paths: list(flags.paths), ids: list(flags.ids) }));
      const words = preflightWords(request);
      if (words < PREFLIGHT_MIN_WORDS) {
        out(`⚠ this request has ${words} ${words === 1 ? "word" : "words"}; a preflight needs at least ${PREFLIGHT_MIN_WORDS} to count, so it does not unlock editing. Run it again with the task in one sentence.`);
      }
      return;
    }
    case "plan": {
      if (!sub) throw new AgdError("Usage: agd plan <CR-ID>");
      out(renderPlan(root, gov, sub));
      return;
    }
    case "change":
      return changeCommand(root, gov, sub, rest, flags);
    case "bmad":
      return bmadCommand(root, gov, sub, rest, flags);
    case "docs": {
      if (sub === "new") {
        const key = rest[0];
        const a = assessDocumentation(root, gov);
        const doc = a.docs.find((d) => d.key === key);
        if (!doc) throw new AgdError(`Unknown document "${key}". Keys: ${a.docs.map((d) => d.key).join(", ")}`);
        if (!doc.create?.template || !doc.create?.path) throw new AgdError(`"${key}" has no template: ${doc.create?.bmad ? `use BMAD ${doc.create.bmad}` : doc.create?.agd ?? `edit ${doc.create?.path}`}`);
        const src = [path.join(root, ".engineering/templates/docs", doc.create.template), path.join(HERE, "../../harness/docs-templates", doc.create.template)].find((f) => existsSync(f));
        if (!src) throw new AgdError(`Template ${doc.create.template} not found (run "agd upgrade")`);
        const dest = path.join(root, doc.create.path);
        if (existsSync(dest) && !flags.force) throw new AgdError(`${doc.create.path} already exists (edit it, or --force)`);
        mkdirSync(path.dirname(dest), { recursive: true });
        copyFileSync(src, dest);
        out(`✓ ${doc.create.path} created from the "${key}" template. Fill it inside the current change request.`);
        return;
      }
      if (sub && sub !== "assess") throw new AgdError("Usage: agd docs [assess] [--json] [--expect has_ui,has_api,…] | agd docs new <key>");
      const a = assessDocumentation(root, gov, { expect: list(flags.expect) });
      if (flags.json) {
        const { catalog, ...rest_ } = a;
        return out(JSON.stringify({ ...rest_, docs: a.docs.map(({ key, title, level, required, present, why, owner }) => ({ key, title, level, required, present, why, owner })), missing: a.missing.map((d) => d.key), upcoming: a.upcoming.map((d) => d.key) }, null, 2));
      }
      out(renderAssessment(a));
      return;
    }
    case "arch": {
      if (sub !== "check") throw new AgdError("Usage: agd arch check [files...]");
      const r = checkFiles(root, gov, rest.length ? rest : undefined);
      for (const v of r.violations) out(`✗ ${formatViolation(v)}`);
      out(r.rules ? `${r.violations.length ? "✗" : "✓"} ${r.rules} architecture rule(s), ${r.checked} file(s) checked, ${r.violations.length} violation(s)` : `No architecture rules in ${gov.normative.architecture_rules}`);
      if (r.violations.length) process.exitCode = 1;
      return;
    }
    case "models": {
      if (sub === "show") {
        const models = loadModels(root);
        const agents = opencodeDebugAgents(root);
        out(`Effective models as resolved by OpenCode (mode ${models.mode}):`);
        for (const row of effectiveModelRows(models, agents, { designWindow: designWindow(root), all: Boolean(flags.all) })) out(row);
        return;
      }
      if (sub === "profile" || sub === "profiles") return profileCommand(root, sub, rest, flags);
      if (sub !== "check") throw new AgdError("Usage: agd models check | show | profile [name] | profiles init");
      const result = checkModels(root, availableModels(root));
      if (flags.json) return out(JSON.stringify(result, null, 2));
      out(`Routing mode: ${result.mode}`);
      const raw = loadModels(root, { raw: true });
      if (hasProfiles(raw)) {
        out(`Profile: ${activeProfileName(raw)} — each role's models below are its fallback chain, in order`);
        for (const p of checkProfiles(raw)) {
          out(`${p.level === "error" ? "✗" : "⚠"} ${p.message}`);
          if (p.level === "error") process.exitCode = 1;
        }
      }
      for (const r of result.roles) {
        out(`${r.satisfiable ? (r.preferredAvailable ? "✓" : "⚠") : "✗"} ${r.role.padEnd(20)} agents: ${r.agents.join(", ") || "-"}`);
        for (const row of result.rows.filter((x) => x.role === r.role)) out(`    ${row.available ? "available  " : "unavailable"} ${row.ref}${row.preferred ? "  (preferred)" : ""}`);
      }
      const bad = result.roles.filter((r) => !r.satisfiable);
      if (bad.length) {
        out(`\n${bad.length} role(s) cannot be satisfied: connect the provider (opencode auth login …) or fix the model ids in ${PATHS.models}. Keep mode at "correct" until this passes.`);
        process.exitCode = 1;
      } else if (result.mode !== "enforce") out(`\nAll roles are satisfiable. You can set "mode": "enforce" in ${PATHS.models}.`);
      return;
    }
    case "routing": {
      if (sub !== "report") throw new AgdError("Usage: agd routing report [--since 7d] [--json]");
      const events = readRoutingLog(root, { since: flags.since });
      const summary = summarize(events.filter((e) => e.event === "model.request" || e.event === "subagent.corrected"));
      if (flags.json) return out(JSON.stringify(summary, null, 2));
      out(renderSummary(summary));
      return;
    }
    case "usage": {
      const by = flags["group-by"] ?? flags.by ?? "model"; // --by: the older name, kept for this command
      if (!USAGE_GROUPS.includes(by)) throw new AgdError(`Usage: agd usage [--since 7d] [--group-by ${USAGE_GROUPS.join("|")}] [--json]`);
      const summary = summarizeUsage(readUsageLog(root, { since: flags.since }), { by });
      if (flags.json) return out(JSON.stringify(summary, null, 2));
      if (!summary.total.steps) return out(`No usage recorded yet${flags.since ? ` in the last ${flags.since}` : ""}. The OpenCode guard writes ${PATHS.usageLog} as models answer.`);
      out(renderUsage(summary, { since: flags.since }));
      return;
    }
    case "garden": {
      const report = gardenReport(root, gov, { since: flags.since, component: typeof flags.component === "string" ? flags.component : undefined });
      if (flags.fixture !== undefined) {
        // Only the JSON, so a human can redirect it into .engineering/rule-fixtures/ (human-only).
        const f = report.findings.find((x) => x.component === flags.fixture);
        if (typeof flags.fixture !== "string" || !f?.fixture) {
          const offered = report.findings.filter((x) => x.fixture).map((x) => x.component);
          throw new AgdError(`--fixture needs a component whose garden finding is an architecture rule${offered.length ? ` (${offered.join(", ")})` : " (none now)"}`);
        }
        return out(JSON.stringify(f.fixture.content, null, 2));
      }
      if (flags.json) return out(JSON.stringify(report, null, 2));
      out(renderGarden(report));
      return;
    }
    case "metrics": {
      if (flags.baseline) {
        const r = writeBaselineMetrics(root, { force: Boolean(flags.force) });
        if (!r.baseline) return out(`No Git repository at ${root}: nothing to measure. Run "agd metrics --baseline" again after the first commit.`);
        const b = r.baseline;
        const summary = b.to
          ? `${b.commits} commits in the ${b.window_days} days before ${b.to.slice(0, 10)}: ${b.commits_per_week} per week, ${b.revert_share === null ? "n/a" : `${Math.round(b.revert_share * 100)}%`} reverts, ${b.fix_share === null ? "n/a" : `${Math.round(b.fix_share * 100)}%`} fixes, median ${b.files_changed_median ?? "n/a"} files per commit`
          : "no Git history before agd";
        out(r.written ? `✓ ${r.file} written: ${summary}\n  Commit it: agd metrics compares this period with it ("Before agd").` : `${r.file} already recorded (${summary}); it is kept. Recompute it with --force.`);
        return;
      }
      const report = metricsReport(root, gov, { since: flags.since === undefined ? undefined : String(flags.since) });
      if (flags.pending) {
        const lines = renderPending(report);
        if (lines.length) out(lines.join("\n"));
        return;
      }
      if (flags.json) return out(JSON.stringify(report, null, 2));
      out(flags.markdown ? renderMetricsMarkdown(report) : renderMetrics(report));
      return;
    }
    case "ci": {
      if (sub !== "import") throw new AgdError('Usage: agd ci import [--file <path>|-] (reads "gh run list --json ..." output; stdin by default)');
      const source = typeof flags.file === "string" ? flags.file : "-";
      const text = source === "-" ? readFileSync(0, "utf8") : readFileSync(path.resolve(source), "utf8");
      const r = importCiRuns(root, gov, text);
      out(`✓ ${r.file}: ${r.imported} run(s) imported: ${r.added} new, ${r.updated} updated, ${r.unattributed} unattributed (${r.total} stored).`);
      out(`  Commit the file: agd garden and trust read failed runs from it (agd garden --json).`);
      return;
    }
    default:
      throw new AgdError(`Unknown command "${cmd}". Run "agd help".`);
  }
}

/** agd models profile [name] · agd models profiles init — human commands (they edit models.json). */
function profileCommand(root, sub, rest, flags) {
  const file = path.join(root, PATHS.models);
  const raw = loadModels(root, { raw: true });
  if (sub === "profiles") {
    if (rest[0] !== "init") throw new AgdError("Usage: agd models profiles init");
    const h = harnessRoot();
    if (!h) throw new AgdError("Run it with the agd launcher (the harness clone), which carries the profile template.");
    const { models, added } = seedProfiles(raw, readJsonc(path.join(h, "template", PATHS.models)));
    if (!added) return out(`${PATHS.models} already has profiles (${Object.keys(raw.profiles).join(", ")}).`);
    if (existsSync(file)) copyFileSync(file, `${file}.bak`);
    const { missing, ...clean } = models;
    writeFileSync(file, JSON.stringify(clean, null, 2) + "\n");
    out(`✓ Added profiles to ${PATHS.models} (previous file: ${PATHS.models}.bak).`);
    out(`  Your role models were kept as the catalog of their family; families you had no model for came from the template.`);
    out(`  Next: "agd models check" to verify every model id, then restart OpenCode.`);
    return;
  }
  if (!hasProfiles(raw)) throw new AgdError(`No profiles in ${PATHS.models}. Add them with "agd models profiles init".`);
  const name = rest[0];
  if (!name) {
    const active = activeProfileName(raw);
    for (const [n, p] of Object.entries(raw.profiles)) {
      out(`${n === active ? "●" : "○"} ${n}${p.description ? ` — ${p.description}` : ""}`);
      const firsts = Object.keys(raw.catalog).map((role) => `${role}: ${FAMILY_LABELS[primaryFamily(p, role) ?? fallbackSettings(raw).order[0]] ?? "?"}`);
      out(`    ${firsts.join(" · ")}`);
    }
    out(`\nFallback: ${fallbackSettings(raw).order.map((f) => FAMILY_LABELS[f] ?? f).join(" → ")} (always ends in ${FAMILY_LABELS[fallbackSettings(raw).cushion]}). Switch: agd models profile <name>`);
    return;
  }
  if (!raw.profiles[name]) throw new AgdError(`Unknown profile "${name}" (${Object.keys(raw.profiles).join(", ")})`);
  const text = readFileSync(file, "utf8");
  const next = /("profile"\s*:\s*)"[^"]*"/.test(text) ? text.replace(/("profile"\s*:\s*)"[^"]*"/, `$1"${name}"`) : text.replace(/\{/, `{\n  "profile": "${name}",`);
  writeFileSync(file, next);
  out(`✓ Profile: ${name}. Restart OpenCode (or run /modelos → Perfil) so agents pick up their new models.`);
}

function bmadCommand(root, gov, sub, rest, flags) {
  switch (sub) {
    case "install": {
      const version = loadStack(stackFile()).components["bmad-method"].version;
      const r = installBmad(root, gov, { version, force: Boolean(flags.force), dryRun: Boolean(flags["dry-run"]), log: out });
      out(`✓ BMAD ${r.version} (${r.action})${r.removed.length ? `; removed: ${r.removed.join(", ")}` : ""}`);
      if (!flags["dry-run"]) refreshSkillRegistry(root, { skip: Boolean(flags["no-skill-registry"]), log: out });
      return;
    }
    case "prune": {
      const removed = pruneBmad(root, gov);
      out(removed.length ? `✓ removed ${removed.join(", ")}` : "✓ nothing to prune");
      return;
    }
    case "import": {
      const r = importBmad(root, gov, rest[0], { from: flags.from });
      out(`✓ ${r.files.length} BMAD artifact(s) frozen into ${r.dest}\n  Convert them into baseline drafts with the engineering-bootstrap / engineering-change skill.`);
      return;
    }
    case "status":
    case undefined: {
      const st = bmadStatus(root);
      const pinned = loadStack(stackFile()).components["bmad-method"].version;
      if (!st.installed) return out(`BMAD not installed (pinned ${pinned}). Run: agd bmad install`);
      out(`BMAD ${st.version}${st.version === pinned ? "" : ` (pinned ${pinned}: run agd bmad install)`} · ${st.skills.length} skill(s):`);
      for (const s of st.skills) out(`  ${s}`);
      return;
    }
    default:
      throw new AgdError(`Unknown bmad subcommand "${sub}"`);
  }
}

function sh(cmd, args, cwd) {
  return spawnPortable(cmd, args, { cwd, stdio: "inherit" }).status === 0;
}

const INSTALLABLE = new Set(["opencode", "opencode-plugin-sdk", "engram", "gentle-ai"]);

function updateCommand(components, flags) {
  const h = harnessRoot();
  if (!h) throw new AgdError("Run updates from the harness clone (bin/agd), where stack.lock.json lives.");
  const file = path.join(h, "stack.lock.json");

  if (flags.self) {
    out(`→ updating the harness: git -C ${h} pull --ff-only`);
    if (!sh("git", ["-C", h, "pull", "--ff-only"])) throw new AgdError("git pull failed; resolve it and re-run");
    // Re-run with the freshly pulled code and install exactly the shared lock (no version discovery).
    const args = [...process.argv.slice(2).filter((a) => a !== "--self"), "--locked"];
    const r = spawnSync(process.execPath, [path.join(h, "tools/agd/agd.mjs"), ...args], { stdio: "inherit" });
    process.exitCode = r.status ?? 1;
    return;
  }

  const stack = loadStack(file);
  let changed = [];
  if (flags.locked) {
    out(`Installing the shared lock ${stack.stack_version} (no version discovery)`);
    changed = [...UPDATABLE, "opencode-plugin-sdk"];
  } else if (flags.rollback) {
    const previous = rollbackLock(file);
    out(`✓ stack.lock.json restored to ${previous.stack_version}`);
    changed = UPDATABLE.flatMap((n) => (n === "opencode" ? [n, "opencode-plugin-sdk"] : [n])).filter((n) => previous.components[n]?.version !== stack.components[n]?.version);
  } else {
    const plan = planUpdate(stack, { components, to: flags.to, allowMajor: Boolean(flags["allow-major"]) });
    out(`Stack ${stack.stack_version}:`);
    for (const c of plan.changes) {
      const state = c.upToDate ? "up to date" : c.blocked ? `BLOCKED — ${c.reason}` : `${c.from} → ${c.to}${c.major ? " (major)" : ""}${c.downgrade ? " (downgrade)" : ""}${c.follows ? ` (with ${c.follows})` : ""}`;
      out(`  ${c.upToDate ? "✓" : c.blocked ? "✗" : "↑"} ${c.name.padEnd(20)} ${c.upToDate ? c.from : ""} ${state}`);
    }
    const pending = plan.changes.filter((c) => !c.upToDate && !c.blocked && c.to);
    if (flags.check || flags["dry-run"]) {
      if (pending.length) out(`\nApply with: agd update ${components.join(" ")}`.trimEnd());
      return;
    }
    if (!pending.length) out("\nNothing to update.");
    else {
      const { next, applied } = applyPlan(stack, plan);
      writeLock(file, next);
      changed = applied.map((c) => c.name);
      out(`\n✓ stack.lock.json → ${next.stack_version} (previous lock kept for "agd update --rollback")`);
    }
  }

  const nextStack = loadStack(file);
  const toInstall = changed.filter((n) => INSTALLABLE.has(n));
  if (toInstall.length && !flags["no-install"]) {
    const plan = planInstall(nextStack, { components: toInstall });
    for (const p of plan.problems) out(`✗ ${p}`);
    if (plan.problems.length && !flags.force) throw new AgdError("Fix the problems above (lock already updated; re-run `agd update` or `agd install`).");
    let executed;
    try {
      executed = executeInstall(plan, { log: out });
    } catch (error) {
      throw new AgdError(`${error.message}\nstack.lock.json is already updated. Finish with "agd install", or undo with "agd update --rollback".`);
    }
    if ((executed.includes("gentle-ai") || executed.includes("opencode-plugin-sdk")) && which("gentle-ai") && !flags["no-sync"]) {
      out("→ gentle-ai sync (refresh Gentle AI's managed agents, skills and plugins for the new versions)");
      if (!sh("gentle-ai", ["sync"])) out("⚠ gentle-ai sync failed: run `gentle-ai doctor`");
    }
  }

  const projects = flags["all-projects"] ? liveProjects() : list(flags.projects).map((p) => path.resolve(p));
  for (const p of projects) {
    out(`\n→ project ${p}`);
    stampHumanCommand(p, "update");
    const { actions } = upgradeProject(p, { force: Boolean(flags.force) });
    printActions(actions.length ? actions : [{ kind: "ok", path: "managed files up to date" }]);
    stampHumanCommand(p, "update");
    const gov = loadGovernance(p);
    const st = bmadStatus(p);
    const pinnedBmad = nextStack.components["bmad-method"].version;
    if (bmadConfig(gov).enabled && st.installed && st.version !== pinnedBmad) {
      const r = installBmad(p, gov, { version: pinnedBmad, log: out });
      out(`✓ BMAD ${r.version} (${r.action})`);
    }
    const extra = path.join(p, PATHS.extra);
    const lf = nextStack.components["langfuse-plugin"];
    if (existsSync(extra)) {
      const text = readFileSync(extra, "utf8");
      const updated = text.replace(new RegExp(`${lf.package.replace(/[/@.]/g, "\\$&")}@\\d+\\.\\d+\\.\\d+`, "g"), `${lf.package}@${lf.version}`);
      if (updated !== text) {
        writeFileSync(extra, updated);
        configureProject(p);
        out(`✓ ${lf.package} pinned to ${lf.version} in ${PATHS.extra}`);
      }
    }
  }
  if (!projects.length && changed.length) out(`\nProjects were not touched. Refresh them with: agd update --all-projects (registered: ${liveProjects().length})`);

  if (changed.length || projects.length) {
    out("\nHealth after update:");
    for (const c of doctorStack(nextStack)) out(`  ${{ pass: "✓", warn: "⚠", fail: "✗" }[c.status]} ${c.name.padEnd(20)} ${c.message}`);
    if (!flags.locked) out(`\nCommit stack.lock.json in ${h} and push. Other machines then run: agd update --self --all-projects`);
  }
}

/** The stable fields of a change request in --json listings. */
const changeRow = (c) => ({ id: c.id, state: c.state, type: c.meta.type ?? null, title: c.meta.title ?? null });

function changeCommand(root, gov, sub, rest, flags) {
  const validate = () => verifyProject(root, gov).report.errors.map((e) => `${e.code}: ${e.message}`);
  switch (sub) {
    case "new": {
      const cr = createChange(root, gov, {
        title: rest.join(" ") || flags.title,
        type: flags.type ?? "feature",
        affects: list(flags.affects),
        introduces: list(flags.introduces),
        scope: list(flags.scope),
        acceptance: criteriaFromInput(flags.criteria),
        risk: flags.risk ?? "medium",
        author: flags.author ?? "agent",
      });
      out(`✓ ${cr.id} created at ${cr.relDir}/change.md
  Next: fill its impact analysis, then ask the user to open the design window by typing: !agd change design ${cr.id}
  Inside the window, edit docs/ directly; "agd change digest ${cr.id}" shows what the approval will accept.`);
      if (!list(flags.scope).length) {
        out(`⚠ No scope: ${cr.id} cannot be approved until its front matter lists the paths it authorizes, e.g. scope: ["src/billing/**", "tests/billing/**"] (or create it with --scope).`);
      }
      return;
    }
    case "draft": {
      const [id, target] = rest;
      if (!id || !target) throw new AgdError("Usage: agd change draft <CR-ID> <normative-file>");
      const r = draftFile(root, gov, id, target);
      out(`✓ edit ${r.draft}  (becomes ${r.target} when promoted)`);
      return;
    }
    case "adr": {
      const [id, ...title] = rest;
      const r = draftAdr(root, gov, id, { title: title.join(" ") || flags.title, supersedes: list(flags.supersedes) });
      out(`✓ ${r.adrId} drafted at ${r.draft}  (becomes ${r.target} when promoted)`);
      return;
    }
    case "list":
    case undefined: {
      const shown = listChanges(root, gov).filter((c) => !flags.state || c.state === flags.state);
      if (flags.json) return out(JSON.stringify(shown.map(changeRow), null, 2));
      for (const c of shown) {
        out(`${c.id}  ${c.state.padEnd(8)} ${String(c.meta.type ?? "").padEnd(10)} ${c.meta.title ?? ""}`);
      }
      return;
    }
    case "show": {
      const cr = findChange(root, gov, rest[0]);
      if (flags.json) {
        return out(JSON.stringify({ id: cr.id, state: cr.state, dir: cr.relDir, meta: cr.meta, drafts: cr.drafts.filter((d) => d !== ".gitkeep"), text: readFileSync(cr.file, "utf8") }, null, 2));
      }
      out(readFileSync(cr.file, "utf8"));
      out(`\nDrafts (${cr.drafts.filter((d) => d !== ".gitkeep").length}): ${cr.drafts.filter((d) => d !== ".gitkeep").join(", ") || "none"}`);
      return;
    }
    case "rebase": {
      const { changed } = rebaseChange(root, gov, rest[0]);
      out(changed.length ? `⚠ ${changed.join(", ")} changed in the baseline since drafting. Re-apply your edits on top of the current text and re-review.` : "✓ drafts are current");
      return;
    }
    case "design": {
      if (flags.close) {
        const w = designWindow(root);
        closeDesignWindow(root, { suspend: true });
        out(w ? `✓ design window closed for ${w.cr} (not approved; ${w.files.length} recorded file(s) stay as they are)` : "✓ no design window was open");
        return;
      }
      if (!rest[0]) throw new AgdError("Usage: agd change design <CR-ID> | agd change design --close");
      const w = openDesignWindow(root, gov, rest[0], { by: humanName(root, flags) });
      out(`✓ design window open for ${w.cr}: any agent may now edit the baseline; each edited file is recorded for ${w.cr}.
  Review with "agd change digest ${w.cr}", approve with "agd change approve ${w.cr}" (accepts every baseline file changed since now, and names the ones edited outside the agent) or close with "agd change design --close".`);
      return;
    }
    case "digest": {
      if (!rest[0]) throw new AgdError("Usage: agd change digest <CR-ID>");
      out(renderDigest(changeDigest(root, gov, rest[0])));
      return;
    }
    case "diff": {
      if (!rest[0]) throw new AgdError("Usage: agd change diff <CR-ID>");
      const d = changeDiff(root, gov, rest[0]);
      if (!d.base) return out(`Diff of ${d.cr}: no Git commit to compare with. Read the ${d.files.length} file(s) that "agd change digest ${d.cr}" lists.`);
      out(`Diff of ${d.cr}: ${d.files.length} normative file(s) its approval would accept, against ${d.base}`);
      out(d.text.trim() ? d.text : "(no textual difference)");
      return;
    }
    case "approve": {
      const cr = approveChange(root, gov, rest[0], { by: humanName(root, flags), note: flags.note, validate, ack: Boolean(flags.ack) });
      if (cr.digest) out(renderDigest(cr.digest));
      if (!cr.meta.baseline_after) {
        out(`✓ ${cr.id} approved by ${cr.meta.approved_by} → ${cr.relDir}\n  It carries drafts: apply them with "agd change promote ${cr.id}"${cr.digest?.attention.length ? " --ack (the attention items above are acknowledged there)" : ""}.`);
      } else if (cr.digest?.baseline.changed) {
        out(`✓ ${cr.id} approved by ${cr.meta.approved_by}: baseline v${cr.meta.baseline_after} accepted\n  Commit docs/, the change request and .engineering/baseline.json together (CODEOWNERS reviews the PR).\n  Implementation then references it: "Change-Request: ${cr.id}".`);
      } else {
        out(`✓ ${cr.id} approved by ${cr.meta.approved_by}: no baseline change, baseline stays v${cr.meta.baseline_after}\n  Commit the change request. Implementation then references it: "Change-Request: ${cr.id}".`);
      }
      for (const w of cr.warnings ?? []) out(`⚠ ${w.code}: ${w.message}`);
      return;
    }
    case "reject": {
      const cr = rejectChange(root, gov, rest[0], { by: humanName(root, flags), reason: flags.reason });
      out(`✓ ${cr.id} rejected → ${cr.relDir}`);
      return;
    }
    case "promote": {
      const r = promoteChange(root, gov, rest[0], { by: humanName(root, flags), validate, ack: Boolean(flags.ack) });
      out(renderDigest(r.digest));
      out(`✓ ${r.cr.id} promoted: baseline v${r.version}\n  Commit, then implement with "Change-Request: ${r.cr.id}" in commits.`);
      for (const w of r.warnings ?? []) out(`⚠ ${w.code}: ${w.message}`);
      return;
    }
    case "start": {
      const a = startChange(root, gov, rest[0], { by: humanName(root, flags) });
      out(`✓ active change: ${a.id} ${a.title ?? ""} (local, not committed)`);
      return;
    }
    case "stop":
      stopChange(root);
      out("✓ no active change");
      return;
    case "close": {
      const cr = closeChange(root, gov, rest[0], {
        by: humanName(root, flags),
        status: flags.status ?? "implemented",
        note: flags.note,
        met: stated(flags.met),
        waived: stated(flags.waived),
        evidence: entries(flags.evidence),
        reasons: entries(flags.reason),
        replay: entries(flags.replay),
      });
      if (activeChange(root)?.id === cr.id) stopChange(root);
      out(`✓ ${cr.id} closed as ${cr.meta.status} → ${cr.relDir}`);
      const { criteria_met: met, criteria_waived: waived } = cr.meta;
      if (met || waived) out(`  criteria met: ${[met ?? []].flat().join(", ") || "none"} · waived: ${[waived ?? []].flat().join(", ") || "none"}`);
      for (const e of [cr.meta.criteria_replay ?? []].flat()) out(`  replay: ${e} (passed; CI replays it with the base ref's control CLI)`);
      for (const e of [cr.meta.criteria_evidence ?? []].flat()) out(`  evidence: ${e}`);
      for (const e of [cr.meta.criteria_waived_reasons ?? []].flat()) out(`  waived because: ${e}`);
      // After the archive, never fatal: the close happened; what follows is measurement.
      const ci = importCiAtClose(root, gov, cr);
      if (ci.imported) out(`  CI runs of ${ci.branch}: ${ci.imported.imported} read, ${ci.imported.added} new, ${ci.imported.updated} updated → ${ci.imported.file}`);
      else out(`ℹ CI_IMPORT_SKIPPED: ${ci.skipped}. Import them later with: ${ci.command}`);
      try {
        out(`  metrics: ${writeChangeMetrics(root, gov, cr, { ci }).file}`);
      } catch (error) {
        out(`⚠ metrics.json not written: ${error.message}`);
      }
      const trailer = gov.change_control?.cr_trailer ?? "Change-Request";
      const commitPaths = closeCommitPaths(root, cr, ci);
      const uncommitted = uncommittedWarning(root, gov, commitPaths);
      if (uncommitted) out(`⚠ ${uncommitted}`);
      out(`  commit the close: git add ${commitPaths.join(" ")} && git commit -m "docs: close ${cr.id}" -m "${trailer}: ${cr.id}"`);
      return;
    }
    default:
      throw new AgdError(`Unknown change subcommand "${sub}"`);
  }
}

const norm = (p) => {
  let real = path.resolve(p);
  try {
    real = realpathSync(real); // `npm link` / global installs invoke the CLI through a symlink
  } catch {}
  return process.platform === "win32" ? real.toLowerCase() : real;
};
const isMain = Boolean(process.argv[1]) && norm(process.argv[1]) === norm(fileURLToPath(import.meta.url));
if (isMain) {
  // `agd … | head` closes the pipe early: exit quietly instead of crashing.
  process.stdout.on("error", (error) => {
    if (error.code === "EPIPE") process.exit(process.exitCode ?? 0);
    throw error;
  });
  main(process.argv.slice(2)).catch((error) => {
    if (error instanceof AgdError) {
      process.stderr.write(`agd: ${error.message}\n`);
      process.exitCode = error.exitCode ?? 1;
    } else {
      process.stderr.write(`agd: unexpected error: ${error.stack ?? error}\n`);
      process.exitCode = 2;
    }
  });
}

export { main };
