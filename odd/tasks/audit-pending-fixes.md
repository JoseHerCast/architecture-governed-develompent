# Feature: audit pending fixes

Branch: `fix/audit-pending` (from `master` at fa32bfb). Work in progress only: when done, `master` is
fast-forwarded and the branch deleted (the repository keeps a single branch).
Engram mirror: `odd/audit-pending-fixes/tasks`
Source: Engram topic `audits/agd-pending-status` (open findings of audits #1 and #2).
Delivery strategy: `single-pr` equivalent — the user wants everything on `master`; no chained PRs.

## Objective

Close the open findings of both audits that do not break installed projects.

## Out of scope (breaking renames, a separate user decision)

`update` vs `upgrade`, Spanish slash commands, `engineering-*` skill prefix, renaming existing error codes.
Not fixable in agd: the instruction load added by the user's global Gentle AI configuration.

## Tasks

- [x] T1 Change-request lifecycle integrity
  - human edits inside the design window are accepted (approve takes every normative file changed since the
    window opened, or refuses with a clear message; never silently accepts nothing)
  - `reject` only for proposed CRs; documented undo for an approved one
  - defect: a patch CR on a branch that already carries an approved design change must not re-accept files
  - `change close --met/--waived` on a CR without criteria is an error; `change new --criteria`
  - `agd verify` warns about malformed criteria in proposed CRs
  - open questions block approval; the digest shows a review verdict when a review exists
  - the guard injects the plan of the started change when several CRs are approved
- [x] T2 Guard hardening
  - hidden human-only commands use the same classifier as direct ones
  - agents' own prompts, skills, plugin and CI workflows become human-only paths
  - protected trees are snapshotted around each shell call: changes outside a window are reverted and
    reported; inside a window they are recorded for the CR
  - `git add`/`git commit` of approved baseline files is allowed to agents (the approval commit has an owner)
  - `context`/`preflight` label unapproved text as UNAPPROVED
  - preflight: `--help` and empty requests do not count; shorter validity; edits outside declared paths logged
  - the `agd` agent uses the design model while a design window is open
- [x] T3 Gate and architecture rules
  - CI runs the base branch's CLI; `--strict` covers `--diff` warnings; CI runs strict with a tolerated list
  - optional human-set verification command run by the gate
  - `allow_only` rule type; warning for accepted ADRs with no rule and no review-only marker; warning when a
    rule covers files in unsupported languages
  - index `UJ-N` and `AD-N`; context names the items it omits; CODEOWNERS covers `docs/design/`
- [x] T4 CLI and prompts
  - `init` next steps match the single-agent flow; no silent `skill-registry refresh`
  - `install --dry-run` shows the launcher and the global OpenCode config edit
  - `models check|show` do not write the routing log
  - dead `--yes` removed; every flag and environment variable in help; `--risk` value shown; `usage --group-by`
  - `npm run test:host` works on Windows and finds the real OpenCode executable
  - prompts: one question at a time everywhere; no hardcoded `main`; BMAD fixed paths and closing step;
    `doctor` checks `uv`
- [ ] T5 Docs
  - glossary, recovery section, language policy, full error-code catalog checked by a test, files created by
    `init`, `odd/` explained, one branch-and-PR story across getting-started and workflow, who commits the
    approval and when to close, when to use separate design agents
- [ ] T6 Live check with a real cheap model (scope, criteria, plan, close) and record it in compatibility.md

## Acceptance criteria

1. Each open critical and high finding in `audits/agd-pending-status` is fixed with a test, or listed below as
   residual with the reason.
2. `npm test` and the loopback host test pass on Windows.
3. Every documented command, flag and code exists in the code.

## Progress

| Task | Route | Status | Evidence |
|---|---|---|---|
| T1 | delegated writer (2+ non-trivial files) | done | RED: 7 new tests failed plus plan.test.mjs failing to load; GREEN: npm test 133/133 (parent re-ran). Window state gains `snapshot` (hash per normative file at open); approval accepts every normative file changed since then and lists unrecorded ones as "Edited outside the agent". New codes `CR_NOT_PROPOSED`, `CR_OPEN_QUESTIONS`, `DESIGN_WINDOW_NO_SNAPSHOT`; flag `change new --criteria`; front matter `open_questions`; review lines `Verdict:` and `Reviewed:`. Open: another CR approved while a window is open can still take a human edit made during that window; `verify --strict` now fails on incomplete proposed CRs (matters for T3). |
| T2 | delegated writer | done | RED: 12 new tests failed, then 1 more for the HEAD rule; GREEN: npm test 146/146 and loopback host test 5/5 on Windows (parent ran both). One classifier (`classifyAgd`) for direct and wrapped agd commands. `AGD_HUMAN_ONLY_PATHS` always merged. Shell snapshot: changed protected files are restored unless their content is what Git has at HEAD (`kept_committed`); discarded versions go to `.engineering/local/reverted/`; the note is appended to the tool result (the host cannot fail a completed call). New keys `runtime.protect_shell_writes`, `runtime.protect_shell_max_file_bytes`, top-level `design_window_role` in models.json; preflight validity default 4 h (projects seeded with 12 keep it). Known limits: text filter is bypassable by indirection (the snapshot is the backstop); text mentioning a human-only agd command is denied even in a commit message; write-and-commit in one call is kept (CI fingerprints catch it); session model reload on window open unverified. |
| T3 | delegated writer | done | RED: 7 failures (two new test files failing to load, 4 index-kind tests, CODEOWNERS assertion); GREEN: npm test 163/163 (parent re-ran). Workflow materializes the base ref's `.engineering/agd` with `git archive` and falls back to the PR copy (with a warning) when the base has no agd or an agd without `tolerated_warnings`. CI runs `--strict`; `ci.tolerated_warnings` default lists work-in-progress and reviewer-notice codes; not tolerated: `OWNERS_PLACEHOLDER`, `RULE_UNSUPPORTED_FILES`, `NO_MODEL_POLICY` and structural codes. New: `verify --checks`, `ci.verification_command`, `allow_only_paths|modules`, `ADR_WITHOUT_RULE`, `RULE_UNSUPPORTED_FILES`, `RULE_MATCHES_NOTHING`, `COMPONENTS_EMPTY`, `COMPONENT_MATCHES_NOTHING`, kinds `UJ` and `AD`. Not tested: a real GitHub Actions run. Limit: the workflow file itself is PR-controlled; closing that needs a repository ruleset outside agd. |
| T4 | delegated writer | done | RED: cli.test.mjs failing to load plus 2 failures (quiet guard, BMAD facts); GREEN: npm test 185/185 and `npm run test:host` 5/5 on Windows through the new launcher (parent ran both). `HELP` is checked against the flags the code reads, in both directions. Removed `--yes` and `init --dir`. New: `agd change diff`, `-C`, `usage --group-by`, `--no-skill-registry`, `--json` on status/change list/change show, `AGD_GUARD_QUIET`, doctor checks (`guard-plugin`, `opencode-config`, `uv`). Deviations: doctor compares opencode.jsonc with the generated one because OpenCode auto-loads `.opencode/plugins/`; `change diff` uses the default-branch merge base; BMAD facts reach only the five overridden workflows; `AGD_GUARD_QUIET` silences every guard log line. Left for T5: `harness/docs-templates/*` still show `FR-001`. |

## Residual (cannot be closed by a tool)

## Next step

T5.
