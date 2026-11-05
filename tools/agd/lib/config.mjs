// Loading and defaulting of the project's .engineering/* configuration.
import { existsSync } from "node:fs";
import path from "node:path";
import { AgdError, readJsonc } from "./util.mjs";

export const PATHS = {
  governance: ".engineering/governance.json",
  models: ".engineering/models.json",
  baseline: ".engineering/baseline.json",
  extra: ".engineering/opencode.extra.json",
  lock: ".engineering/agd.lock.json",
  policy: ".engineering/policy/engineering-policy.md",
  local: ".engineering/local",
  activeChange: ".engineering/local/active-change.json",
  routingLog: ".engineering/local/routing.jsonl",
  governanceLog: ".engineering/local/governance.jsonl",
  vendoredCli: ".engineering/agd/agd.mjs",
};

export const ID_PATTERN = /\b(FR|BR|NFR|CT|ADR|CR)-\d{3,4}\b/g;

export const ITEM_STATUSES = ["draft", "proposed", "accepted", "deprecated", "superseded", "rejected"];
export const INACTIVE_STATUSES = ["deprecated", "superseded", "rejected"];

export const CHANGE_STATES = {
  proposed: ["proposed"],
  approved: ["approved"],
  archived: ["implemented", "rejected", "withdrawn"],
};

export const DEFAULT_GOVERNANCE = {
  schema_version: 1,
  project: "project",
  owners: ["@your-github-user"],
  normative: {
    requirements: ["docs/product/requirements.md"],
    business_rules: ["docs/product/business-rules.md"],
    non_functional: ["docs/product/non-functional.md"],
    architecture: ["docs/architecture/architecture.md"],
    decisions_dir: "docs/architecture/adr",
    contracts_dir: "docs/contracts",
    components: "docs/architecture/components.json",
  },
  // Paths whose content is normative: only changed through an approved change request.
  normative_paths: ["docs/product/**", "docs/architecture/**", "docs/contracts/**"],
  // Paths agents may never modify (approvals, baseline, governance config, gates).
  human_only_paths: [
    "changes/approved/**",
    "changes/archived/**",
    ".engineering/**",
    ".github/CODEOWNERS",
    ".github/workflows/engineering-gates.yml",
    ".opencode/opencode.jsonc",
    ".opencode/plugins/agd-guard.js",
    ".claude/settings.json",
  ],
  // Non-authoritative sources: evidence only, never requirements.
  historical_paths: ["odd/**", "changes/archived/**", ".atl/**", "_bmad-output/**"],
  changes_dir: "changes",
  implementation_paths: ["src/**", "lib/**", "app/**", "apps/**", "packages/**", "services/**", "internal/**", "cmd/**"],
  change_control: {
    // Implementation diffs up to this many changed lines may land without a change request.
    trivial_max_changed_lines: 40,
    // The referenced change request must already be approved on the base branch.
    require_prior_approval: true,
    // Normative changes must equal the approved drafts byte-for-byte.
    normative_changes_must_match_drafts: true,
    cr_trailer: "Change-Request",
    branch_pattern: "(?:^|/)(CR-\\d{4})(?:\\b|-)",
  },
  runtime: {
    // "allow" | "require-active-change": whether agents may edit implementation paths without `agd change start`.
    implementation_edits: "allow",
    shell_guard: true,
  },
  traceability: {
    // "off" | "warn" | "error": implementation files not mapped to any component.
    unmapped_implementation: "warn",
  },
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

export function loadGovernance(root) {
  const file = path.join(root, PATHS.governance);
  if (!existsSync(file)) throw new AgdError(`Missing ${PATHS.governance}`, { code: "NO_GOVERNANCE" });
  const gov = merge(DEFAULT_GOVERNANCE, readJsonc(file));
  if (gov.schema_version !== 1) throw new AgdError(`${PATHS.governance}: unsupported schema_version ${gov.schema_version}`);
  return gov;
}

export function loadModels(root) {
  const file = path.join(root, PATHS.models);
  if (!existsSync(file)) return { ...DEFAULT_MODELS, missing: true };
  return merge(DEFAULT_MODELS, readJsonc(file));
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
