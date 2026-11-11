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

- `scope` is a list of globs in the CR front matter, approved by the human with the CR. Feature and structural
  CRs need it at approval; legacy approved CRs without it only warn in CI.
- A CR archived on the base branch no longer authorizes new code.
- Governed code = `implementation_paths` plus any tracked file with a code extension, minus
  `change_control.exempt_paths`.
- `approve` cannot prompt (it runs from OpenCode shell mode), so attention items (rewritten item bodies,
  rule or `except` changes, removed rules) block until the human repeats the command with `--ack`.
- A `--type patch` CR may be approved without a baseline change (fixes the `CR_EMPTY` dead end).
- `change close --status implemented` requires the human to state each acceptance criterion as met or waived.

## Tasks

- [ ] T1 CI gate checks what the CR authorizes
  - `scope` in CR front matter (`change new --scope`); approval of feature/structural CRs requires it
  - `verifyDiff`: implementation files outside the cited CRs' scope fail (`IMPLEMENTATION_OUT_OF_SCOPE`);
    a CR archived on base does not authorize; legacy CR without scope warns
  - governed code = implementation paths + code extensions − exempt paths
  - `verifyDiff` loads governance from the base ref; `HUMAN_ONLY_CHANGED` becomes a warning
  - checks: lifecycle/verify unit tests first (RED), `npm test`
- [ ] T2 One design path and an informed approval
  - refuse `change draft|adr` while a window is open; refuse approving a CR with both drafts and window files;
    lead `change new` output, the CR template and the skill with the window
  - ledger stores a body hash per ID; a body change outside `affects` fails, inside `affects` is reported
  - approval digest (IDs added/changed/rewritten, rule and `except` deltas); attention items need `--ack`
  - `validateRules`: error when `except` covers `from`
  - `--type patch` CR approvable without a baseline change
  - tool messages (preflight, guard, policy, skills) point to `!agd change design`, and skills name `agd`
  - checks: ledger/design-window/archrules unit tests first (RED), `npm test`
- [ ] T3 Deterministic work order
  - `acceptance` list in CR front matter (id, text, governing IDs); approval of feature/structural CRs requires it
  - `agd plan <CR>`: one row per criterion with governing IDs, component paths, scope, verification
  - guard appends the work-order pointer (or the plan when one CR is approved) to subagent delegations
  - `agd.md` delegation template; policy reconciles the authority of `odd/` specs with the CR
  - `change close --status implemented` requires `--met`/`--waived` covering every criterion
  - checks: unit tests first (RED), plugin test for the hook, `npm test`; live hook behaviour stays unverified
- [ ] T4 Docs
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

## Next step

T1.
