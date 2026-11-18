# Feature: automated metrics

Branch: `feat/automated-metrics` (from `master` at f666e50). Work in progress only: when done, `master` is
fast-forwarded and the branch deleted.
Engram mirror: `odd/automated-metrics/tasks` (pending: Engram disconnected when this file was created).
Source: re-analysis of pilot readiness against the Gustavo review profile (session of 2026-11-17).
Delivery: everything on `master`; no chained PRs. Every task ships with its user documentation.

## Objective

A 2–4 week pilot produces trustworthy data with almost no human effort: data is captured by the steps that already
happen, persisted in the repository, reported in decision units by CI, and surfaced to the human only when a
decision is needed. When every met criterion is proved by a replay, the agent closes the CR itself and the human's
merge is the final decision.

## Problem (Gustavo profile gates, all BLOCKED today)

- Persisted artifacts: denials, routing, tokens and cost live only in `.engineering/local/*.jsonl` on each machine.
- Fold the second pass into the first: `agd ci import` is a separate manual pipeline.
- Decision units: `garden` and `usage` print raw tables, not decisions.
- Features nobody finds: `garden` and trust are only seen if someone remembers to run them.
- Single source of truth: cost is per session, quality per CR; they never meet.

## Decisions

- No new human step. Data rides on events that already exist: model steps (guard), the close commit, pushes to the
  default branch (CI) and session start (agent).
- Usage lines carry the branch and the CR resolved from it, so cost and mistakes are attributable to a CR.
- The close commit writes `changes/archived/<CR>/metrics.json` (tokens, cost, mistakes, timings) from this machine's
  local logs; local data enters the repository without an export command.
- Close imports CI runs automatically when `gh` is installed and authenticated; otherwise it says so and
  `agd ci import` stays the manual equivalent.
- `agd metrics` reads repository data only and reports in decision units (cost and days per feature, waiting time
  for the human, components that may run in parallel, rules to keep or remove). CI publishes it as the job summary
  on pushes to the default branch (no write permission needed).
- The agent shows pending decisions at session start instead of a weekly review ritual.
- `agd init` records a pre-agd baseline from Git history so the pilot has something to compare against.
- Agent close (user decision 2026-11-17): the agent may run `change close` only when every criterion is met (none
  waived) and each has at least one passing `--replay`; otherwise close stays human-only. Switch
  `change_control.agent_close` (default true). CI replays the evidence again and the human's merge is the decision.

## Tasks

- [x] T1 Agent close with full replay proof
  - guard and CLI allow an agent `change close` only with `--met` covering every criterion, no `--waived`, and a
    `--replay` per criterion; anything else stays `AGD_HUMAN_COMMAND`; the close records `closed_by: agent`
  - Claude Code settings: decide how the generated deny list expresses this (it is pattern-based) and document it
  - plan template and `agd` agent prompt: close it yourself when every criterion has a replay
  - docs: workflow (human steps per change type), governance, glossary, error codes, upgrade, README
- [x] T2 Attributable usage and per-CR metrics at close
  - usage, governance and routing log lines carry `branch` and `cr` (from `change_control.branch_pattern`)
  - close writes `changes/archived/<CR>/metrics.json`: sessions, tokens, cost by model, mistakes by signal, timings
    (created → design opened → approved → closed)
  - close imports CI runs when `gh` is available (bounded, no failure if absent); `CI_IMPORT_SKIPPED` note
  - docs
- [x] T3 `agd metrics` and the CI summary
  - repository-only report in decision units, `--json` and `--markdown`; trends from close dates
  - workflow template: on push to the default branch, write `agd metrics --markdown` to `$GITHUB_STEP_SUMMARY`
  - docs
- [x] T4 Decisions surfaced at session start, and pre-agd baseline
  - the guard (or the agent prompt via `agd preflight`/`agd status`) lists pending decisions: garden findings above
    threshold, rules with verdict `worse`/`no change`, components that changed trust level
  - `agd init` (and `agd metrics --baseline` for already-installed projects) records pre-agd Git history metrics
  - docs
- [x] T6 Fixes from the live check
  - D1: agent close refuses while files outside `changes/` are uncommitted (replays must run on committed code); plan and close output tell the agent to commit the implementation first
  - D2: the "Before agd" current side starts at the adoption commit when `--since` reaches before it
  - D3: `change new` records `created_at` (timestamp); timings use it, falling back to the date
  - minor: warn when a preflight request is too short to unlock editing; human-command denials keep the flags in the suggested `!agd` command; `CI_IMPORT_SKIPPED` says when `gh` is not installed
  - docs for each
- [x] T5 Live check with a real cheap model, recorded in compatibility.md; update the "Modo de trabajo" page

## Acceptance criteria

1. A pilot needs no human command to produce its metrics; every automated path keeps a manual equivalent.
2. Per-CR cost and mistakes are in the repository after close, identical on every clone.
3. CI publishes a decision-unit report on each push to the default branch.
4. The agent can close a CR only when every criterion is met and proved by a passing replay; CI replays it again.
5. Every new command, flag, key and code is in `agd help`, the docs and the error-code catalog; tests pass.

## Progress

| Task | Route | Status | Evidence |
|---|---|---|---|
| T1 | delegated writer, plus inline guard fix | done (b6f0afa) | RED: focused run failed the policy, CLI, plan and plugin tests, then the catalog; GREEN: npm test 271/271 and `npm run test:host` 5/5 (parent re-ran both after its fix). Agent close needs `--by agent`, every criterion met, no waived, a `--replay` per criterion and `change_control.agent_close` (default true); otherwise `AGD_HUMAN_COMMAND` naming what is missing. The CLI repeats the check (`CR_AGENT_CLOSE_REFUSED`) and records `closed_by: agent`; limit: the CLI cannot tell a person from an unguarded agent with the same git user, so the guarantee is the guard plus CI replay plus CODEOWNERS. The guard keeps only that CR's folders after an agent close. Claude Code keeps `change close` denied (patterns cannot express the condition). Commit messages are no longer scanned as paths, except when they can run a command substitution. Parent fix: a pre-existing gap let `"$(... > docs/x)"` inside double quotes pass the shell path check (the snapshot still restored it); segments with a command substitution are now never read-only. |
| T2 | delegated writer | done (d50ad63) | RED: metrics.test.mjs failed to load and plugin tests failed (248/250); GREEN: npm test 285/285 (parent re-ran) and `npm run test:host` 5/5 (writer). Guard log lines carry `branch` and `cr` (branch from `.git/HEAD`, cached 5 s; CR from branch_pattern, else the started change). Approval writes `design_opened_at`. Close writes `changes/archived/<CR>/metrics.json` (timings, sessions, tokens, cost by model, mistakes, replays, CI), nulls when data is missing, byte-stable; counts only this machine's sessions (documented). Close imports CI with `gh run list --branch` (no shell, 20 s timeout, skipped without a remote) or notes `CI_IMPORT_SKIPPED` with the manual command; switch `ci.import_at_close`. After an agent close the guard keeps metrics.json and keeps ci-results.json only when it only grew. |
| T3 | delegated writer | done (d5d1beb) | RED: metrics-report.test.mjs failed to load and the workflow step test failed; GREEN: npm test 294/294 (parent re-ran) and `npm run test:host` 5/5 (writer). New lib/report.mjs: `agd metrics [--since] [--json|--markdown]`, repository data only (local logs excluded via `gardenReport({local:false})`), allowed to agents. Decisions first (trust levels per component, rules to keep/remove, waiting-for-human, replay coverage, cost/day trends with 25% and absolute floors), then delivery, cost, quality and trend vs the previous equal period; "not enough data" below `trust.min_crs`. Single clean definition shared with trust (`cleanReasons`). Workflow: step "Metrics summary (default branch)" on push only, writes to `$GITHUB_STEP_SUMMARY`, never fails the job, contents: read. New docs/metrics.md with the manual equivalent of every automated path. Risk: two `git log -p` scans per run on large histories. |
| T4 | delegated writer | done (3c3b3a2) | RED: new test files failed to load (missing exports, undefined PATHS.baselineMetrics); GREEN: npm test 310/310 (parent re-ran) and `npm run test:host` 6/6 with a new host test proving the system-prompt injection on OpenCode 2.2.5. Session decisions: the guard runs `agd metrics --pending` in a child process at plugin load (budget `runtime.session_decisions_budget_ms` 10000, cached per HEAD and UTC day in `.engineering/local/session-decisions.json`) and appends at most 5 lines to the agd agent's system prompt through the session `context` hook; nothing when nothing is pending; switch `runtime.session_decisions`. agd.md relays them one line each and never acts on them alone. Baseline: `.engineering/baseline-metrics.json` (human-only), written by `agd init`/`agd upgrade` when absent from the 90 days before the adoption commit (commits per week, revert share, fix share, median files per commit); `agd metrics --baseline [--force]` is a human command; `agd metrics` adds a "Before agd" comparison. Risks: needs `node` on PATH inside OpenCode; first request waits up to the budget on a cache miss. |
| T6 | delegated writer, plus inline launcher fix | done | RED: new tests failed for D1 (3), D2, D3 and the minors (4); GREEN: npm test 317/317 (parent re-ran) and `npm run test:host` 6/6 (writer). D1: an agent close refuses (`CR_AGENT_CLOSE_REFUSED`) while any tracked change or untracked file outside the changes folder and `.engineering/local/` is uncommitted; a human close only warns; plan, agd.md, commands and skill say commit the implementation, then close, then commit the close. D2: "Before agd" now side clipped to the adoption commit date. D3: `change new` writes `created_at`; timings use it. Minors: short-preflight warning, `!agd` suggestions keep the original arguments, `CI_IMPORT_SKIPPED` also reports a missing `gh`. Parent: `tests/unit/run.mjs` accepts test files (`npm test -- tests/unit/x.test.mjs`) so focused runs stop leaking temp dirs (578 leaked by direct `node --test`, deleted); documented in compatibility.md. |
| T5 | delegated (bounded live run), page inline | done (bd8973a; page version 2) | Throwaway project outside the repo (10 pre-agd commits, fresh `agd init` from this branch, isolated AGD_HOME/AGD_STATE_DIR, no remote, no `gh`), 3 `opencode run` with `opencode-go/kimi-k2.7-code`: 84,887 input tokens without cache, 585,472 cache read, 8,346 output. Observed: baseline-metrics.json from init (3.04 commits/week, revert 10%, fix 20%); the agent closed CR-0002 itself (`--by agent`, two replays, `closed_by: agent`, close commit); agent close missing AC-2's replay and agent `agd metrics --baseline` both `AGD_HUMAN_COMMAND`; metrics.json tokens equal OpenCode's minus the three post-close steps; `CI_IMPORT_SKIPPED` noted; `agd metrics` text/--json/--markdown, "not enough data" with min_crs 3, CI step simulated with main's agd (exit 0); pending decisions injected (`decisions.shown` lines 2) and relayed one line each on a work request, not on a closed request. Defects found (not fixed): agent close accepted with the implementation uncommitted (CI catches it with `REPLAY_FAILED`); "Before agd" current side counts pre-agd commits inside `--since`; waiting days start at UTC midnight of `created`. Recorded in docs/compatibility.md "Prueba en vivo del 2026-11-17 (3)". |

## Next step

Fast-forward master and delete this branch; the user pushes. Follow-ups (not in scope): metrics.json counts only the closing machine's sessions and nothing after the close; a CR with guard denials can still count as clean; the D1 check is CLI-only (no guard pre-check).
