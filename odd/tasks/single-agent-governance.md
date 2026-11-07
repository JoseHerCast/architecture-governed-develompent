# Feature: single-agent governance

Branch: `feat/single-agent-governance` (from `master` at 1a48130)
Engram mirror: `odd/single-agent-governance/tasks`
Delivery strategy: `ask-on-risk` (forecast > 400 lines; chain strategy to be chosen before it is exceeded)

## Objective

One agent in one OpenCode chat runs the whole flow: it checks the baseline, tells the user when a request
needs a redesign, and switches to design work only after the user authorizes it with a human-only command.
After the user approves the design, it implements under that change request. No manual agent switching.

## Problem

- agd design agents are `mode: primary` and agd ships no orchestrator, so roles change by switching agents by hand.
- The design/implementation role is decided by agent name (`policy.mjs:95-97`), not by a human decision.
- The CR lifecycle cannot be trusted by an autonomous agent: `introduces` is never checked, approval accepts
  CRs with no design changes and sweeps unrelated normative edits, CI accepts rejected/archived CRs, and IDs
  can be redefined without detection (FR-13 incident).
- CI forces design and code into separate PRs (`CR_APPROVED_IN_SAME_CHANGE`).

## Decisions

- Option A (user-approved 2026-11-06): one agent whose permissions follow the CR state. The user opens a
  design window with `!agd change design CR-X` (human-only); docs/ edits are allowed only inside it;
  `!agd change approve CR-X` closes it.
- The ID registry lives in the repo (`baseline.json`), computed by agd at approval time. Engram is not the
  source of truth (not in Git or CI, writable by any agent); it keeps sessions, decisions and task tracking.

## Scope

In: CR lifecycle hardening, design mode by CR state, single `agd` agent and skills, CI same-branch flow,
docs and tests for all of it. Out: model-routing changes, installer, proportional-docs detector (separate feature).

## Tasks

- [x] T1 ID ledger and approval integrity
  - approve computes IDs added/changed/superseded from the docs/ diff and stores them per history entry in `baseline.json`
  - approve fails when the CR has no normative changes
  - every `introduces` ID must exist after approval and must not have been defined before (ledger)
  - verify reports an ID whose title changed meaning without supersession, using the ledger
  - fix: CI must not accept rejected/withdrawn CRs (`verify.mjs:293`)
  - checks: unit tests first (RED), `npm test`
- [x] T2 Design mode by CR state
  - `agd change design CR-X` (human-only, denied to agents like `approve`) marks the CR as being designed
  - guard: docs/ edits allowed for any agent only while a design window is open, and recorded as that CR's files
  - approve takes only the files recorded for that CR and closes the window
  - role by agent name kept only as backwards compatibility
  - checks: unit tests (policy, plugin), host test for a docs edit inside/outside the window
- [x] T3 Single `agd` agent
  - ship a primary `agd` agent, set as `default_agent` in the generated `opencode.jsonc`
  - skill flow: preflight → classify → if design needed: create CR, explain why, ask the user to run
    `!agd change design CR-X` → design in the same chat with BMAD skills → ask for `!agd change approve` →
    implement (delegating to Gentle AI subagents) with `Change-Request:` trailer
  - optional: switch to the design model while a design window is open (`session.switchModel`)
  - analyst/architect stay available for users who prefer them
  - checks: scaffold tests, host test that the default agent is `agd`
- [x] T4 CI same-branch flow
  - allow design and code in one branch when the approval commit precedes the implementation commits
  - checks: lifecycle tests for both orders
- [x] T5 Docs
  - README, governance.md, opencode.md: single-agent flow, design window, ledger, Engram's role
  - checks: structural readback

## Acceptance criteria

1. A request needing a redesign makes the agent stop, create a CR and ask the user to open the design window; without it, docs/ edits are denied.
2. Inside the window the same chat edits docs/; after approval it implements; no agent switch is needed.
3. Approving a CR with no design changes fails; approving never includes another CR's files.
4. Redefining an existing ID or citing a rejected CR is reported by verify/CI.
5. All existing tests keep passing.

## Progress

| Task | Route | Status | Evidence |
|---|---|---|---|
| T1 | delegated writer (2+ non-trivial files) | done | RED: 10 new tests in ledger.test.mjs failed; GREEN: npm test 85/85 (parent re-ran). Seeding: lazy at next acceptance for baselines without `ids`; CR_EMPTY also applies to promote. |
| T2 | delegated writer | done | RED: design-window/policy/plugin tests failed; GREEN: npm test 94/94 three times (parent), 55 s. Window state in `.engineering/local/design-window.json` (human-only). Follow-ups: shell writes inside a window are allowed but not recorded; ID ledger diffs the whole index, so IDs can be attributed to another CR approved while a window is open; host test for the window flow pending. T1 RDD assess: medium, under_budget. |
| T3 | delegated writer | done | RED: 3 scaffold tests failed; GREEN: npm test 97/97 (parent re-ran). `default_agent` confirmed in the installed OpenCode V2 schema, not tested in a live OpenCode. `agd` needs a native `docs/**` allow (the guard cannot override a native deny), so only agents with that allow can edit inside a window; Gentle AI subagents cannot. Follow-ups: model switch on window open; `agd` mapping for projects with an existing models.json; host test. Delivery: user asked to continue without stopping, so the branch stays one unit (> 400 lines); the chain decision is deferred to the user. |
| T4 | delegated writer | done | RED: 2 lifecycle tests failed; GREEN: npm test 98/98 (parent re-ran). Default `change_control.require_prior_approval: false` (ordered same-branch flow); `true` restores the strict rule. Existing installs keep `true` written in governance.json until changed. Squash commits pass only if the CR is approved in that commit. |
| T5 | delegated writer (6 docs) | done | Structural readback; commands and codes grepped in code; npm test 98/98. compatibility.md marks the single-agent flow as unit-tested only. |

## Live smoke (2026-11-06, Windows, OpenCode 2.2.5, opencode-go/kimi-k2.7-code)

Throwaway project, one session, no agent switch. Passed: default agent `agd`; redesign request → preflight,
CR created, asks for `!agd change design`, stops; refuses docs edits without a window; inside the window
edits docs and each edit is recorded for the CR; human approve → ledger `added` matches `introduces`, window
closed; implementation commit carries `Change-Request:`; `verify --diff` passes for design + code in one branch.
About 100k input tokens. Not exercised live: the guard's deny (the model refused first; covered by the
loopback host test); delegation to Gentle AI subagents (the agent implemented the small change itself).
Fix: `agd` no longer offers other agents as a way around the window. Not an agd issue: replies in voseo come
from the user's global Gentle AI persona (`~/.config/opencode/AGENTS.md`), which outranks the agent prompt.

## Follow-ups (not in this feature)

- Live check of the guard's deny path and of Gentle AI subagent delegation; run the loopback host test on Windows.
- Switch to the design model while a window is open.
- Record shell writes inside a window; scope the ID ledger diff to the window's files.
- `agd upgrade` migration for `models.json` (`agd` mapping) and `require_prior_approval`.

## Next step

User decides delivery: one PR for the branch or chained PRs; push and merge are the user's.
