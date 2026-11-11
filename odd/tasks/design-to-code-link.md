# Feature: design-to-code link

Branch: `feat/design-to-code-link` (from `master` at 0beac64)
Engram mirror: `odd/design-to-code-link/tasks`
Source: audit #2 (weak-executor design audit, 2026-11-10), Engram topic `audits/agd-weak-model-audit`.
Delivery strategy: `ask-on-risk`. Forecast about 1,300 authored lines (> 400); the user asked to proceed, so the
chain decision is deferred to delivery, as in `single-agent-governance`.

## Objective

Make the link between the approved design and the code mechanical, so a weak executor model cannot comply in
form only: the CI gate checks what a change request authorizes, the human approves seeing what changes, and the
implementer receives a deterministic work order instead of a paraphrase.

## Problem (audit #2 findings addressed)

- C1 Any approved CR authorizes any code; acceptance criteria and tests are never checked.
- C2 Change control covers only `implementation_paths` (eight folders).
- C3 No artifact travels from the approved design to the implementer; agd injects nothing into subagents.
- C4 Two baseline-change mechanisms (drafts → promote, window → approve) can be mixed and lose design.
- H1 The ID ledger compares only title and status. H2 The design window is unscoped and approval shows only
  filenames. H3 The gate reads the PR's own governance. H6 dead end: a fix over the trivial threshold needs an
  approved CR, but a CR with no baseline change fails `CR_EMPTY`. H8 Tool messages contradict the `agd` prompt.

## Scope

In: `verifyDiff`, CR front matter (`scope`, `acceptance`), approval digest and body hashes, drafts/window
exclusion, tool messages, `agd plan`, subagent work order, `change close` criteria, tests and docs for all of it.
Out: shell-guard hardening (H4), new architecture rule types (H5), preflight binding (M1), indexing UJ/Story
(M2), `verify --strict` in CI (M3), BMAD overrides (M4), running the base ref's CLI in the workflow (rest of H3),
audit #1 blockers.

## Decisions

- `scope` is a list of globs in the CR front matter, approved by the human with the CR. Every CR type needs it
  at approval, patch included (decided after T1); legacy approved CRs without it only warn in CI.
- A CR archived on the base branch no longer authorizes new code.
- Governed code = `implementation_paths` plus any tracked file with a code extension, minus
  `change_control.exempt_paths`.
- `approve` cannot prompt (it runs from OpenCode shell mode), so attention items (rewritten item bodies,
  rule or `except` changes, removed rules) block until the human repeats the command with `--ack`.
- A `--type patch` CR may be approved without a baseline change (fixes the `CR_EMPTY` dead end).
- `change close --status implemented` requires the human to state each acceptance criterion as met or waived.

## Tasks

- [x] T1 CI gate checks what the CR authorizes
  - `scope` in CR front matter (`change new --scope`); approval of feature/structural CRs requires it
  - `verifyDiff`: implementation files outside the cited CRs' scope fail (`IMPLEMENTATION_OUT_OF_SCOPE`);
    a CR archived on base does not authorize; legacy CR without scope warns
  - governed code = implementation paths + code extensions − exempt paths
  - `verifyDiff` loads governance from the base ref; `HUMAN_ONLY_CHANGED` becomes a warning
  - checks: lifecycle/verify unit tests first (RED), `npm test`
- [x] T2 One design path and an informed approval
  - refuse `change draft|adr` while a window is open; refuse approving a CR with both drafts and window files;
    lead `change new` output, the CR template and the skill with the window
  - ledger stores a body hash per ID; a body change outside `affects` fails, inside `affects` is reported
  - approval digest (IDs added/changed/rewritten, rule and `except` deltas); attention items need `--ack`
  - `validateRules`: error when `except` covers `from`
  - `--type patch` CR approvable without a baseline change
  - tool messages (preflight, guard, policy, skills) point to `!agd change design`, and skills name `agd`
  - checks: ledger/design-window/archrules unit tests first (RED), `npm test`
- [x] T3 Deterministic work order
  - `acceptance` list in CR front matter (id, text, governing IDs); approval of feature/structural CRs requires it
  - `agd plan <CR>`: one row per criterion with governing IDs, component paths, scope, verification
  - guard appends the work-order pointer (or the plan when one CR is approved) to subagent delegations
  - `agd.md` delegation template; policy reconciles the authority of `odd/` specs with the CR
  - `change close --status implemented` requires `--met`/`--waived` covering every criterion
  - checks: unit tests first (RED), plugin test for the hook, `npm test`; live hook behaviour stays unverified
- [x] T4 Docs
  - governance.md, workflow.md, getting-started.md, upgrade.md (migration), compatibility.md
  - checks: structural readback, commands and codes grepped in code

## Acceptance criteria

1. A diff outside the cited CR's scope, or in a code folder not listed in `implementation_paths`, fails the gate.
2. A PR cannot relax its own gate by editing `governance.json`.
3. Rewriting an accepted item's body without listing it in `affects` fails approval; weakening a rule needs `--ack`.
4. Mixing drafts and window edits is refused before anything is lost.
5. `agd plan CR-X` prints the same work order every time; a CR cannot be closed as implemented without stating its criteria.
6. All existing tests keep passing.

## Progress

| Task | Route | Status | Evidence |
|---|---|---|---|
| T0 | inline (one mechanical file) | done | b8a70ad `.gitattributes` (`* text=auto eol=lf`): the checkout had CRLF working files (autocrlf, audit #1 blocker 3), which failed scaffold.test.mjs:84 and blocked verification. Tree renormalized. |
| T1 | delegated writer (2+ non-trivial files) | done | 2f58cbb. RED: 4 new lifecycle tests failed; GREEN: npm test 102/102 (parent re-ran after LF fix). Scope is read at the base ref when the CR is approved on base, so a PR cannot widen it. `${changes_dir}/**` is always exempt. Runtime guard and `UNMAPPED_IMPLEMENTATION` still use `implementation_paths` only. RDD assess: medium, under_budget. Decision after T1: scope is required for every CR type, patch included (done in T2), to close the unscoped-patch loophole. |
| T2 | delegated writer | done | RED: 14 tests failed (11 new, 3 adapted); GREEN: npm test 113/113 (parent re-ran). About 670 insertions: acceptance is now planned without writing, then written, and a rule registry in baseline.json records previous rules. Shapes: `ids[ID].body_sha256`; top-level `rules[AR] = {sha256, except}`; `history[].ids.rewritten`; `history[].rules`. A patch CR with no baseline change is recorded only in the CR front matter (no history entry, no version bump). Rewrite checks apply only to items in the accepted files. First approval touching rules.json on a baseline without a rule registry needs `--ack` once. Open: title changes are not attention items yet (T3); `harness/policy/documentation.json:40` still suggests `agd change adr` (T4). |
| T3 | delegated writer | done | RED: 6 failures (new plan tests, 3 delegation tests, title ack, agents may run plan); GREEN: npm test 123/123 (parent re-ran). Criterion line: `- AC-1 [FR-3, BR-2]: text` under the acceptance section of change.md; other non-blank lines there are an error (`CR_ACCEPTANCE_MALFORMED`). New: `agd plan <CR>`, `change close --met/--waived`, `change_control.require_acceptance`, `runtime.inject_work_order`, `runtime.work_order_max_chars`. The guard appends the block to `call.input.prompt` (field taken from the host fixture). Open: no CLI flag for criteria on `change new`; with several approved CRs the guard gives a pointer even when one is the started change; `agd verify` does not warn about malformed criteria in proposed CRs. |
| Host | inline (one mechanical test line) | done | e0911e0. The loopback host test (real OpenCode 2.2.5 binary, fake model) passes 5/5 on Windows with `AGD_HOST_TEST=1` and `AGD_OPENCODE_BIN` set to the real `opencode.exe`; it asserts that the work order reaches the subagent prompt. The test now sets `AGD_STATE_DIR` so limits stay inside the test home. |
| T4 | delegated writer (7 docs) | done | Structural readback: every documented command, flag, code and key grepped in code; examples are real output from a scratch project. npm test 123/123 (parent re-ran). |

## Follow-ups (not in this feature)

- Defect: approving a patch CR on a branch that already carries an approved design change re-accepts that branch's normative files and bumps the baseline (`changedNormativeFiles` diffs against the main branch).
- `change close --met/--waived` is silently ignored on a CR without criteria.
- `agd change new` has no flag for acceptance criteria; `agd verify` does not warn about malformed criteria in proposed CRs.
- With several approved CRs the guard injects a pointer even when one is the started change.
- `verify --strict` does not promote `--diff` warnings; the CI workflow still runs the PR's own vendored CLI.
- `docs/documentation.md:42` still lists `agd change adr` as the way to create ADRs.
- Not exercised with a real model: the scope/criteria/plan flow and delegation to Gentle AI subagents.
- Still open from audit #2: H4 shell guard, H5 rule types, H7 unapproved text labelled accepted, M1-M7. From audit #1: human edits in the window, hidden human-only commands, `reject` of approved CRs.

## Next step

User decides delivery: one PR for the branch or chained PRs; push and merge are the user's.
