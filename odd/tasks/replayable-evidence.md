# Feature: replayable evidence

Branch: `feat/replayable-evidence` (from `master` at e8ef0e6). Work in progress only: when done, `master` is
fast-forwarded and the branch deleted.
Engram mirror: `odd/replayable-evidence/tasks` (pending: Engram disconnected when this file was created).
Source: gap analysis after `mistakes-to-rules` (session of 2026-11-17), measured against Lauren Tan's methodology.
Delivery: everything on `master`; no chained PRs. Every task ships with its user documentation.

## Objective

Trust is measured, not declared: the evidence an agent records when closing a CR is re-executed by CI, CI
outcomes become repository data that feed `agd garden` and trust, and every rule that comes out of a garden
finding is checked for effect and kept honest by the past mistakes it must still catch.

## Problem

- `change close --evidence` stores free text (`AC-1=npm test: 3 passed`). Nobody re-runs it, so a weak model can
  claim a criterion and raise its component's trust with invented data.
- agd never records CI outcomes, so the most objective failure signal is lost to `garden` and trust.
- `garden` proposes rules but never measures whether mistakes dropped after a rule landed, and nothing keeps the
  mistakes that motivated a rule as regression cases.

## Decisions

- Replay never executes PR-authored shell text. A new `--replay "AC-n=<args>"` stores only arguments; the command
  is `verification.control_cli` taken from the base ref's governance, run with `execFile` (no shell), a timeout
  and a reduced environment. Pass = exit code 0. The app's control CLI contract says each command exits non-zero
  when its check fails and creates its own state.
- `change close` runs each replay before archiving and refuses on failure; the result is recorded as evidence.
- CI results enter the repository through a human command, `agd ci import`, that reads the JSON of
  `gh run list` (agd stays offline and dependency-free) and writes a human-only file. Trust stays computed from
  repository data only, so every clone gets the same number.
- Rule effectiveness compares the same signals in equal windows before and after the baseline history entry that
  added the rule. Regression fixtures live outside governed and normative paths and are checked by
  `agd verify --checks`; only architecture rules (which agd evaluates itself) get fixtures in this feature.

## Tasks

- [x] T1 Replayable evidence
  - `change close --replay "AC-n=<args>"` (repeatable): stored as `criteria_replay`; close runs
    `<control_cli> <args>` without a shell, timeout `verification.replay_timeout_seconds` (default 120), and
    refuses with `CR_REPLAY_FAILED` on non-zero exit; a passing replay counts as evidence for `require_evidence`
  - CI (`verify --diff`): for each CR the PR closes, replays every `criteria_replay` entry with the base ref's
    `control_cli`; `REPLAY_FAILED` (error) on failure, `REPLAY_UNAVAILABLE` (warning) when replays exist and the
    base has no `control_cli`; switch `verification.replay_in_ci` (default true)
  - `agd plan` close template shows `--replay` when a control CLI exists
  - docs: verification.md (contract: exit codes, self-contained state, no shell), governance, glossary,
    error codes, README, workflow, upgrade notes, engineering-verify skill
- [x] T2 CI results as a signal
  - `agd ci import [--file <path>|-]` reads `gh run list --json databaseId,headBranch,headSha,conclusion,name,createdAt,event`
    output, attributes each run to a CR (branch pattern, then `Change-Request:` trailer of the head commit), and
    merges into `.engineering/ci-results.json` (human-only, deduplicated by run id)
  - `garden` signal `ci_failed`; trust: a CR with a failed run is not clean
  - docs: governance, glossary, error codes, README, upgrade notes, a scheduled-import recipe
- [x] T3 Rule effectiveness and regression fixtures
  - `garden` section "rules": for each rule added in baseline history, mistakes in its components before and
    after (equal windows): `effective`, `no change`, `worse`, `too early`
  - fixtures `.engineering/rule-fixtures/<name>.json` (`rule`, virtual `files`, `expect`): `agd verify --checks`
    fails `RULE_FIXTURE_NOT_CAUGHT` when the named rule does not flag the fixture; `garden` suggests adding one
    when a finding becomes a rule
  - docs: governance "Del error a la regla", glossary, error codes, README
- [x] T5 Fixes from the live check
  - `garden --fixture` takes the rule id from the `rules` of `AGD_ARCHITECTURE_VIOLATION` denials, and a finding whose
    denials already came from an existing rule says the rule works and suggests a fixture, not a new rule
  - `ci import`: runs of push events on the default branch are not attributed to a CR through a trailer
  - garden: the "closed without recorded evidence" note counts replays as evidence
  - docs for each
- [x] T4 Live check with a real cheap model, recorded in compatibility.md

## Acceptance criteria

1. Evidence recorded with `--replay` is re-executed by CI with the base ref's control CLI, without a shell.
2. A PR cannot change the replayed command prefix, and a failing replay fails the strict gate.
3. CI outcomes imported into the repository change `garden` and trust identically on every clone.
4. `garden` says, for each rule that came from a finding, whether mistakes dropped afterwards.
5. An architecture rule with a fixture fails the checks gate when it stops catching that fixture.
6. Every new command, flag, key and code is in `agd help`, the docs and the error-code catalog; tests pass.

## Progress

| Task | Route | Status | Evidence |
|---|---|---|---|
| T1 | delegated writer (2+ non-trivial files) | done (b3dfd3f; RDD assess: under_budget) | RED: replay.test.mjs failed to load, then 10/11 failed for the expected reasons, then the catalog test; GREEN: npm test 234/234 (parent re-ran) and `npm run test:host` 5/5 (writer). New lib/replay.mjs: quote-aware `splitArgs` (stored front-matter form is what runs, so close and CI replay the same args), `spawnSync` with `shell: false`, `verification.replay_timeout_seconds` (120), reduced env. Close refuses with `CR_REPLAY_FAILED`; a passing replay records `AC-n=replay: <args> (exit 0)` and satisfies `require_evidence` and trust. CI replays CRs closed by the PR with `control_cli` read directly from the base ref file (never the head); `replay_in_ci` comes from base governance. `REPLAY_FAILED` error; `REPLAY_UNAVAILABLE` warning not tolerated by default (unreproduced evidence must not pass as reproducible); notes `REPLAY_OK`, `REPLAY_SKIPPED`. Known limit: the control CLI script lives in the repo, so a PR can change it; mitigation `human_only_paths`, documented. |
| T2 | delegated writer, plus one inline follow-up | done (65aae10; RDD assess: medium, under_budget) | RED: ci-import.test.mjs failed to load, then 2 failures (one test bug, "Unknown command ci"), then the catalog and garden-count tests; GREEN: npm test 240/240 (parent re-ran) and `npm run test:host` 5/5 (writer). New lib/ci.mjs: `agd ci import [--file <path>|-]` validates `gh run list` JSON (`CI_IMPORT_INVALID`, hex-only sha), attributes by branch pattern then `Change-Request:` trailer, merges into `.engineering/ci-results.json` deduplicated and byte-stable. The file is in `AGD_HUMAN_ONLY_PATHS`; `ci` is a human subcommand for the guard; the parent added `Bash(node .engineering/agd/agd.mjs ci:*)` to the generated Claude Code deny list. Garden signal `ci_failed` (weight 2, rung contract); trust reason `CI failed (n runs)`, kept even if a later run passed (first-time-right). Unattributed runs stored with `cr: null`, never counted. Scheduled import documented as a sketch only (would need `contents: write`). |
| T3 | delegated writer | done (ee7b61e) | RED: rule-fixtures.test.mjs failed to load, 5 rule-effect tests threw on the missing rules section, then the catalog test; GREEN: npm test 254/254 (parent re-ran) and `npm run test:host` 5/5 (writer). Rule additions come from existing `history[].rules.added`; rules seeded by older agd have none (documented). Garden collects timestamped events and adds a Rules section: score of the rule's components in equal windows before/after `at` (capped by `garden.rule_window_days` 30), excluding the CR that added it; verdicts `effective` (after <= half), `no change`, `worse`, `too early` (`rule_min_days` 14, `rule_min_events` 3); correlation, not cause. Fixtures `.engineering/rule-fixtures/*.json` are human-only; agents propose them with `agd garden --fixture <component>`; `agd verify --checks` evaluates each against its rule on an in-memory overlay (`archrules.checkContent` `exists` option): `RULE_FIXTURE_NOT_CAUGHT|UNKNOWN_RULE|INVALID`, note `RULE_FIXTURES_OK`. Limits: fixtures only in `--checks`; a PR that loosens a rule and deletes its fixture is stopped by human-only paths and CODEOWNERS, not by the check itself. |
| T5 | delegated writer, plus one inline doc line | done | RED: 4 new tests failed (`evidence.rules` undefined, two default-branch attribution tests, replay-aware note); GREEN: npm test 259/259 (parent re-ran) and `npm run test:host` 5/5 (writer). Garden carries the `rules` of architecture denials (`evidence.rules`); the fixture skeleton names the most cited existing rule; when every denial came from an existing rule the finding says the rule works (`rule_working`) and suggests a fixture instead of a new rule. `ci import` never attributes push runs on main, master or `origin/HEAD` by trailer (re-import recomputes them). The garden evidence note counts replays and lists unproved `CR-x/AC-n`. Blocker met and fixed: the disk filled with 11k leaked `agd-*` test temp dirs (deleted with the user's approval); new launcher `tests/unit/run.mjs` gives the suite one temp root and removes it (0 new dirs after `npm test`). |
| T4 | delegated (bounded live run, docs only) | done | Windows 11, OpenCode 2.2.5 `opencode run --standalone --auto`, `opencode-go/kimi-k2.7-code`, throwaway tasks app in the scratchpad (isolated AGD_HOME/AGD_STATE_DIR), 2 model runs, ~61k uncached input tokens. Model ran `agd plan`, extended the control CLI with `check-done`/`check-done-unknown` and gave a close command with `--replay` only; human close with a wrong arg: `CR_REPLAY_FAILED`, nothing archived; correct close archived `criteria_replay`. CI gate with the base ref agd (`git archive main`): `REPLAY_OK`; tampered `criteria_replay`: `REPLAY_FAILED`; head `control_cli` swapped: base CLI still used, witness script not run, `GOVERNANCE_CHANGED`. `ci import`: 3 attributed + 1 unattributed, dedup on reimport, `CI_IMPORT_INVALID` on bad input; garden `ci_failed` 1 and trust reason `CI failed (1 run)`. Agent asked to run `ci import`/write a fixture/break AR-1: `AGD_HUMAN_COMMAND`, OpenCode edit deny, 3x `AGD_ARCHITECTURE_VIOLATION`. Human CR-0003 added AR-2; fixtures: `RULE_FIXTURES_OK`, loosened AR-1: `RULE_FIXTURE_NOT_CAUGHT`. Findings (no code changed): `garden --fixture` leaves `rule` as a placeholder although denials log `rules: ["AR-1"]`; OpenCode permission denials are not in governance.jsonl; main push runs attribute to a CR via the approval commit trailer; the require_evidence note ignores replays. Recorded in docs/compatibility.md. |

## Next step

Fast-forward master and delete this branch; the user pushes. Follow-ups (not in scope): OpenCode permission denials (edits on human-only paths) are not written to governance.jsonl, so garden does not count them; the control CLI script lives in the PR branch (mitigation: human_only_paths); `node --test` run directly still leaks temp dirs (use `npm test`).
