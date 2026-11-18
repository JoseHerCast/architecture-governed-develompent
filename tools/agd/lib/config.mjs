// Loading and defaulting of the project's .engineering/* configuration.
import { existsSync } from "node:fs";
import path from "node:path";
import { matchAny } from "./glob.mjs";
import { AgdError, parseJsonc, readJsonc } from "./util.mjs";
import { resolveProfile } from "./profiles.mjs";

export const PATHS = {
  governance: ".engineering/governance.json",
  models: ".engineering/models.json",
  baseline: ".engineering/baseline.json",
  extra: ".engineering/opencode.extra.json",
  lock: ".engineering/agd.lock.json",
  policy: ".engineering/policy/engineering-policy.md",
  local: ".engineering/local",
  activeChange: ".engineering/local/active-change.json",
  // Open design window (agd change design): human-only like everything under .engineering/.
  designWindow: ".engineering/local/design-window.json",
  routingLog: ".engineering/local/routing.jsonl",
  usageLog: ".engineering/local/usage.jsonl",
  governanceLog: ".engineering/local/governance.jsonl",
  // Stamp left by human-only agd commands, so the guard never undoes one that ran during an agent's shell call.
  cliActivity: ".engineering/local/cli-activity.json",
  // What the guard took out of the tree when it restored protected files after a shell call.
  reverted: ".engineering/local/reverted",
  vendoredCli: ".engineering/agd/agd.mjs",
  // CI outcomes imported by a human (agd ci import): repository data for agd garden and trust.
  ciResults: ".engineering/ci-results.json",
  // Regression fixtures of the architecture rules (agd verify --checks): the mistakes each rule must keep catching.
  ruleFixtures: ".engineering/rule-fixtures",
  // Git history before agd was installed (agd init, agd upgrade, agd metrics --baseline): what agd metrics compares "now" with.
  baselineMetrics: ".engineering/baseline-metrics.json",
  // The guard's cache of `agd metrics --pending`, per HEAD commit and day.
  sessionDecisions: ".engineering/local/session-decisions.json",
};

// FR-1 (BMAD PRDs) and FR-001 (hand-written) are both valid; IDs are compared as written.
export const ID_PATTERN = /\b(FR|BR|NFR|CT|UJ|AD|ADR|CR)-\d+\b/g;

// Baseline item kinds by ID prefix. UJ (user journeys) and AD (architecture spine decisions) come from BMAD
// documents; ADR is an architecture decision record with its own file.
export const KIND_BY_PREFIX = { FR: "requirement", BR: "business-rule", NFR: "non-functional", CT: "contract", UJ: "user-journey", AD: "spine-decision", ADR: "decision" };
// Items defined inside Markdown documents ("## FR-1: …", "- **NFR-2**: …"); ADRs are one file each.
export const INLINE_ITEM_PREFIXES = ["FR", "BR", "NFR", "CT", "UJ", "AD"];
// Kinds a project may keep in a form the index does not read (a table, a diagram): a reference to an
// undefined one is an error only once the project defines at least one item of that kind.
export const OPTIONAL_KIND_PREFIXES = ["UJ", "AD"];

export const ITEM_STATUSES = ["draft", "proposed", "accepted", "deprecated", "superseded", "rejected"];
export const INACTIVE_STATUSES = ["deprecated", "superseded", "rejected"];

export const CHANGE_STATES = {
  proposed: ["proposed"],
  approved: ["approved"],
  archived: ["implemented", "rejected", "withdrawn"],
};

// The agents' own governance: prompts, skills, guard plugin, commands, OpenCode config and CI. Always
// human-only, also in projects whose governance.json lists its own `human_only_paths` (see withDefaults).
export const AGD_HUMAN_ONLY_PATHS = [
  ".opencode/agents/**",
  ".opencode/skills/**",
  ".opencode/plugins/**",
  ".opencode/commands/**",
  ".opencode/opencode.jsonc",
  ".github/workflows/**",
  ".github/CODEOWNERS",
  // Imported CI outcomes feed trust: an agent must not be able to erase its own failures.
  ".engineering/ci-results.json",
  // A rule's fixtures are the mistakes it must still catch: an agent must not be able to delete the one that fails.
  ".engineering/rule-fixtures/**",
];

export const DEFAULT_GOVERNANCE = {
  schema_version: 1,
  project: "project",
  owners: ["@your-github-user"],
  normative: {
    // Every Markdown file under normative_paths is indexed for FR/BR/NFR/CT items, except the
    // decisions and contracts folders (parsed separately) and the exclusions below.
    design_dir: "docs/design",
    decisions_dir: "docs/architecture/adr",
    contracts_dir: "docs/contracts",
    components: "docs/architecture/components.json",
    // Executable dependency rules derived from the ADRs, checked on every edit and in CI.
    architecture_rules: "docs/architecture/rules.json",
    // BMAD working notes that live next to its deliverables: never indexed as baseline items.
    index_exclude: ["**/review-*.md", "**/*validation*.md", "**/*.memlog.md", "**/.memlog.md", "**/README.md", "**/_*.md"],
  },
  // The baseline. Design agents (and the BMAD skills they run) may edit it as part of a change
  // request; implementation agents (Gentle AI ODD) may not. A human approves every change.
  normative_paths: ["docs/**"],
  // Agents allowed to change the baseline: an explicit design / redesign session.
  design_agents: ["agd-analyst", "agd-architect"],
  // Paths agents may never modify (approvals, baseline, governance config, gates).
  human_only_paths: [
    "changes/approved/**",
    "changes/archived/**",
    ".engineering/**",
    ".claude/settings.json",
    ...AGD_HUMAN_ONLY_PATHS,
  ],
  // Non-authoritative sources: evidence only, never requirements.
  historical_paths: ["odd/**", "changes/archived/**", ".atl/**", "_bmad-output/**"],
  changes_dir: "changes",
  implementation_paths: ["src/**", "lib/**", "app/**", "apps/**", "packages/**", "services/**", "internal/**", "cmd/**"],
  change_control: {
    // Implementation diffs up to this many changed lines may land without a change request.
    trivial_max_changed_lines: 40,
    // false (default): a change request may be approved in the same branch/PR as its implementation, as long
    // as the approval commit is an ancestor of (or equal to) every implementation commit that cites it.
    // true (strict): the change request must already be approved on the base branch (design PR merged first).
    require_prior_approval: false,
    // When a change request carries drafts/, the promoted files must equal them byte-for-byte.
    normative_changes_must_match_drafts: true,
    // Every change request must list the paths it authorizes ("scope") to be approved.
    require_scope: true,
    // Feature and structural change requests need acceptance criteria ("- AC-1 [FR-3]: …") to be approved.
    require_acceptance: true,
    // Never counted as governed implementation: tooling and vendored locations, not the product.
    exempt_paths: [".opencode/**", ".claude/**", ".github/**", ".agents/**", ".atl/**", "_bmad/**", "_bmad-output/**", "node_modules/**"],
    // An agent may run "agd change close" itself when every acceptance criterion is stated as met (none waived)
    // and each one has a --replay that passes; anything else stays a human close. CI replays them again.
    agent_close: true,
    cr_trailer: "Change-Request",
    branch_pattern: "(?:^|/)(CR-\\d{4})(?:\\b|-)",
  },
  runtime: {
    // "allow" | "require-active-change": whether agents may edit implementation paths without `agd change start`.
    implementation_edits: "allow",
    shell_guard: true,
    // Implementation agents may not edit files until `agd preflight` ran in their root session.
    require_preflight: true,
    preflight_ttl_hours: 4,
    preflight_exempt_paths: ["changes/proposed/**", "odd/**", ".atl/**", "_bmad-output/**"],
    // Block edits that introduce imports forbidden by docs/architecture/rules.json.
    enforce_architecture_rules: true,
    // Append the work order of the approved change request ("agd plan") to every subagent delegation.
    inject_work_order: true,
    // Add the pending decisions (`agd metrics --pending`) to the agd agent's system prompt at session start. They are
    // computed in a child process at most once per HEAD commit and day, within this budget; over it, the session
    // starts without them.
    session_decisions: true,
    session_decisions_budget_ms: 10000,
    work_order_max_chars: 8000,
    // Snapshot the protected trees (normative and human-only paths) around every agent shell call and
    // restore what the command changed there (inside a design window, normative changes are recorded instead).
    protect_shell_writes: true,
    // Larger protected files are not kept in memory: a change to them is reported but cannot be restored.
    protect_shell_max_file_bytes: 1048576,
    // Deny a second concurrent subagent delegation from the same session when the change request being
    // implemented reaches a component below the "parallel" trust level (see trust.*). Sequential delegation is
    // always allowed.
    trust_gate: true,
    // A delegation whose end the host never reported stops counting as running after this many minutes.
    trust_gate_timeout_minutes: 30,
  },
  documentation: {
    // "auto" or a fixed level 1 | 2 | 3. "high" criticality (security, finance, health…) means level 3.
    level: "auto",
    criticality: "normal",
    // "warn" | "error": how `agd verify` treats documents the current level requires but are missing.
    enforce: "warn",
    exclude: [],
    require: [],
  },
  traceability: {
    // "off" | "warn" | "error": implementation files not mapped to any component.
    unmapped_implementation: "warn",
  },
  ci: {
    // Human-set command the gate runs from the project root ("agd verify --checks"): tests, linters, a build.
    // Empty: nothing runs. On a pull request the command of the base ref is the one that runs.
    verification_command: "",
    // "agd change close" imports the change request's CI runs with "gh run list" when gh is installed and
    // authenticated (bounded, never fails the close; CI_IMPORT_SKIPPED otherwise). false: "agd ci import" only.
    import_at_close: true,
    // Codes a project makes strict on purpose: removed from the tolerated list below.
    strict_warnings: [],
    // Warnings "agd verify --strict" leaves as warnings: states a healthy project legitimately carries. A project's
    // own list is added to this one (see withDefaults); it never replaces it.
    tolerated_warnings: [
      // A proposed change request still being written is normal work in progress.
      "CR_ACCEPTANCE_MISSING",
      "CR_ACCEPTANCE_MALFORMED",
      "CR_SCOPE_MISSING",
      "CR_OPEN_QUESTIONS",
      "CR_UNKNOWN_AFFECTS",
      "CR_DRAFT_STALE",
      // Change requests approved before scopes were required.
      "CR_WITHOUT_SCOPE",
      // Statements for the human reviewer (CODEOWNERS), raised by every approval commit.
      "HUMAN_ONLY_CHANGED",
      "GOVERNANCE_CHANGED",
      // A project between "agd init" and its first accepted baseline.
      "BASELINE_NOT_ACCEPTED",
      // Each has its own severity setting (documentation.enforce, traceability.unmapped_implementation).
      "DOC_MISSING",
      "DOC_LEVEL_UP",
      "UNMAPPED_IMPLEMENTATION",
      "COMPONENTS_EMPTY",
      // Design precedes code: a component or a rule may be accepted before its first file exists.
      "COMPONENT_MATCHES_NOTHING",
      "RULE_MATCHES_NOTHING",
      // ADRs accepted before the "enforcement: review-only" marker existed; adding it needs a change request.
      "ADR_WITHOUT_RULE",
      // A lint suppression added by the diff: listed for the reviewer, who decides. Remove it to make it blocking.
      "SUPPRESSION_ADDED",
      // The feature map is advice for agents verifying the running app, not part of the baseline.
      "FEATURE_MAP_MISSING",
      "FEATURE_MAP_UNKNOWN_JOURNEY",
      "FEATURE_MAP_INCOMPLETE",
      // Code in a component whose trust is below trust.solo_min: listed for the reviewer, who decides.
      "TRUST_RESTRICTED_COMPONENT",
    ],
  },
  verification: {
    // Command prefix of the app's control CLI, run from the project root ("node tools/control-app.mjs"). The
    // project writes and owns it; agd names it in the work order ("<control_cli> doctor"). Empty: none.
    control_cli: "",
    // The feature map: one Markdown file per user journey (UJ-n) saying how to reach and drive it. Derived and
    // NOT normative, although it lives under docs/: agents maintain it without a design window (see
    // isNormativePath), the index never reads it, and approvals never fingerprint it.
    feature_map_dir: "docs/verification/features",
    // true: "agd change close --status implemented" needs --evidence for every met criterion and --reason for
    // every waived one (CR_EVIDENCE_MISSING). false: evidence is optional and recorded when given.
    require_evidence: false,
    // "agd change close --replay AC-n=<args>" runs <control_cli> <args> (no shell); a replay that runs longer fails.
    replay_timeout_seconds: 120,
    // true: "agd verify --diff" replays the criteria_replay of every change request the diff closes, with the
    // control_cli of the base ref (REPLAY_FAILED, REPLAY_UNAVAILABLE). false: CI only notes that it skipped them.
    replay_in_ci: true,
  },
  garden: {
    // Text that marks a lint or type-check suppression in a code line ("agd garden", SUPPRESSION_ADDED in CI).
    // Matched literally and case-sensitively against added lines of governed code files.
    suppression_patterns: [
      "eslint-disable",
      "@ts-ignore",
      "@ts-expect-error",
      "# noqa",
      "# type: ignore",
      "#[allow(",
      "//nolint",
      "@SuppressWarnings",
      "// prettier-ignore",
      "rubocop:disable",
    ],
    // "agd garden" lists findings for the components whose score reaches this value.
    min_score: 5,
    // Rule effectiveness ("agd garden", section Rules): the score of a rule's components in equal windows before and
    // after the acceptance that added it. Each window is the time since that acceptance, at most rule_window_days.
    rule_window_days: 30,
    // Fewer days since the rule, or fewer mistakes than rule_min_events in the window before it: "too early".
    rule_min_days: 14,
    rule_min_events: 3,
  },
  // Trust per component: clean / implemented change requests that reached it (rejected and withdrawn ones are design
  // decisions and do not count), from repository data
  // only (agd garden, agd plan, the guard, the CI). Below min_crs in the sample, trust is unknown (level solo).
  trust: {
    // Change requests closed in the last window_days count; when fewer than min_crs, the last min_crs count.
    window_days: 90,
    min_crs: 3,
    // parallel: trust >= parallel_min and a verification lever (verification.control_cli or ci.verification_command).
    parallel_min: 0.8,
    // restricted: trust < solo_min. In between (or unknown): solo.
    solo_min: 0.5,
  },
  // Components (ids from components.json) whose paths are human-only for agents: agents propose, the human writes.
  // The last step of narrowing a component where agents keep failing; added to human_only_paths (see withDefaults).
  restricted_components: [],
};

export const DEFAULT_MODELS = {
  schema_version: 1,
  mode: "correct",
  unmapped_agents: "observe",
  auxiliary_agents: ["title", "summary", "compaction"],
  roles: {},
  agents: {},
};

function merge(base, override) {
  if (override === undefined) return base;
  if (Array.isArray(base) || Array.isArray(override) || typeof base !== "object" || typeof override !== "object" || base === null || override === null) {
    return override;
  }
  const out = { ...base };
  for (const [k, v] of Object.entries(override)) out[k] = merge(base[k], v);
  return out;
}

function withDefaults(data, source, components = []) {
  const gov = merge(DEFAULT_GOVERNANCE, data);
  if (gov.schema_version !== 1) throw new AgdError(`${source}: unsupported schema_version ${gov.schema_version}`);
  // A project's own list replaces the default array; agd's protections over the agents' governance are added back.
  gov.human_only_paths = [...new Set([...(gov.human_only_paths ?? []), ...AGD_HUMAN_ONLY_PATHS])];
  // restricted_components: the paths of each listed component become human-only too (agents propose, the human writes).
  const restricted = new Set([gov.restricted_components ?? []].flat().map(String));
  gov.restricted_components = [...restricted];
  gov.restricted_paths = components.filter((c) => restricted.has(String(c?.id))).flatMap((c) => [c.paths ?? []].flat().map((p) => ({ component: String(c.id), path: String(p) })));
  gov.human_only_paths = [...new Set([...gov.human_only_paths, ...gov.restricted_paths.map((r) => r.path)])];
  // Tolerated warnings are additive: the agd defaults plus the project's own codes, so a code agd starts tolerating
  // reaches projects whose governance.json lists an older array. ci.strict_warnings takes codes out on purpose.
  const strict = new Set([gov.ci?.strict_warnings ?? []].flat());
  gov.ci = {
    ...gov.ci,
    strict_warnings: [...strict],
    tolerated_warnings: [...new Set([...DEFAULT_GOVERNANCE.ci.tolerated_warnings, ...[gov.ci?.tolerated_warnings ?? []].flat()])].filter((c) => !strict.has(c)),
  };
  // Maintaining the feature map is routine agent work: no preflight needed (see verification.feature_map_dir).
  gov.runtime = { ...gov.runtime, preflight_exempt_paths: [...new Set([...[gov.runtime?.preflight_exempt_paths ?? []].flat(), ...nonNormativeGlobs(gov)])] };
  return gov;
}

export function loadGovernance(root) {
  const file = path.join(root, PATHS.governance);
  if (!existsSync(file)) throw new AgdError(`Missing ${PATHS.governance}`, { code: "NO_GOVERNANCE" });
  const data = readJsonc(file);
  // Components are read only to resolve restricted_components; an unreadable components.json is reported by verify.
  let components = [];
  if ([data.restricted_components ?? []].flat().length) {
    try {
      components = loadComponents(root, merge(DEFAULT_GOVERNANCE, data)).components;
    } catch {
      components = [];
    }
  }
  return withDefaults(data, PATHS.governance, components);
}

/**
 * Governance from the text of a governance.json (e.g. read at a git ref), with the same defaults as loadGovernance.
 * restricted_components resolve only with the given components (none by default).
 */
export function parseGovernance(text, source = PATHS.governance, { components = [] } = {}) {
  return withDefaults(parseJsonc(text, source), source, components);
}

/** The model policy. With profiles, the active profile is resolved into roles[role].models fallback chains. */
export function loadModels(root, { raw = false } = {}) {
  const file = path.join(root, PATHS.models);
  if (!existsSync(file)) return { ...DEFAULT_MODELS, missing: true };
  const models = merge(DEFAULT_MODELS, readJsonc(file));
  return raw ? models : resolveProfile(models);
}

export function loadBaseline(root) {
  const file = path.join(root, PATHS.baseline);
  if (!existsSync(file)) return { schema_version: 1, version: "0.0.0", status: "missing", history: [] };
  return { history: [], ...readJsonc(file) };
}

export function loadComponents(root, gov) {
  const rel = gov.normative.components;
  if (!rel) return { components: [] };
  const file = path.join(root, rel);
  if (!existsSync(file)) return { components: [], missing: true };
  const data = readJsonc(file);
  return { components: Array.isArray(data.components) ? data.components : [] };
}

/** Every glob that should be treated as normative, including the explicit sources. */
export function normativeGlobs(gov) {
  return gov.normative_paths ?? [];
}

/** The feature map directory without a trailing slash, or "" when none is configured. */
export function featureMapDir(gov) {
  return String(gov.verification?.feature_map_dir ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

/**
 * Globs under normative_paths that are not baseline: the feature map, a derived layer agents keep current
 * (Lauren Tan's "maintain the verification skill" routine). The baseline says what must be; the map only says how
 * to reach and drive it, so requiring a change request for each update would make it stale.
 */
export function nonNormativeGlobs(gov) {
  const dir = featureMapDir(gov);
  return dir ? [`${dir}/**`] : [];
}

/** Whether a repository-relative path is part of the baseline: under normative_paths and not the feature map. */
export function isNormativePath(gov, rel) {
  return matchAny(rel, gov.normative_paths ?? []) && !matchAny(rel, nonNormativeGlobs(gov));
}
