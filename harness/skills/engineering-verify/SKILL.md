---
name: engineering-verify
description: "Trigger: verify the app, control CLI, feature map, /verificar, prove a criterion, FEATURE_MAP_MISSING. Drive the running app and keep its feature map current."
license: Apache-2.0
metadata:
  author: agd
  version: "1.0"
---

## Activation Contract

Use when the user runs `/verificar`, asks to verify a change against the running app, after each change request
closes as implemented, on the maintenance routine, or when `agd verify` reports `FEATURE_MAP_*`.

## Hard Rules

- The baseline (`docs/` except the feature map) says what must be; the feature map only says how to reach and drive
  it. Never copy requirements into the map; cite their IDs.
- The feature map (`verification.feature_map_dir`, default `docs/verification/features`) is not normative: edit it
  without a design window. Everything else under `docs/` still needs one.
- `.engineering/governance.json` is human-only. Never edit it: give the user the exact JSON to add.
- Never claim a criterion is met without evidence. Say what you could not verify and why.
- Read `CLI`, `DIR` from `verification` in `.engineering/governance.json` (read-only).

## Decision Gates

| State | Do |
|---|---|
| `control_cli` empty, no CLI in the repo | Step 1, then 2 |
| CLI exists, map missing or stale | Step 2 |
| Verifying an implemented change | Step 3 |
| Routine or after a close | Step 4 |

## Execution Steps

1. **Build the lever.** Create the app's control CLI in implementation paths (e.g. `tools/control-app.mjs`):
   1. `doctor` first: is the app running and reachable, with what config. Exit non-zero with the fix.
   2. Small subcommands that drive the app as a user would (`new-session`, `send`, `press`, `snapshot`,
      `screenshot`, `wait-settle`, `feature-flag`, `trace`, `console`, `network-log`: pick what fits).
   3. `--json` on every command; `--dry-run` on every destructive one; rich `--help` per subcommand.
   4. Errors say what to do next ("app not running: start it with npm run dev"), never a bare stack.
   5. Ask the user to add to `.engineering/governance.json`, then wait:
      `"verification": { "control_cli": "node tools/control-app.mjs" }`.
2. **Map the journeys.** `node .engineering/agd/agd.mjs context --search "UJ-"`, then for each accepted `UJ-n`
   explore the app with the CLI and write `DIR/UJ-<n>-<slug>.md`: first heading `# UJ-<n>: <title>`, then exactly
   `## Sub-features`, `## How to get to it` (user point of view), `## Driving it` (CLI commands, copy-paste ready),
   `## Gotchas`, optional `## Evidence` (a sample run). Keep `DIR/README.md` as the index. Run
   `node .engineering/agd/agd.mjs verify` until no `FEATURE_MAP_*` warning remains.
3. **Prove a change.** For each criterion in `agd plan <CR>`: run `CLI doctor`, exercise the user path from its
   "Driving it" recipe, check side effects (data stored, messages sent, logs), not only what is shown.
   Prefer replayable evidence: when one control CLI command proves the criterion, record its arguments as
   `--replay "AC-n=<args>"` (no CLI prefix). `close` runs `CLI <args>` without a shell before archiving and CI runs it
   again with the base branch's CLI, so the command must exit non-zero when the check fails, create its own state
   (no earlier session or data), be deterministic and finish within `verification.replay_timeout_seconds`. If no
   such command exists, add a check subcommand to the CLI (for example `check-triage --alert 42`). Otherwise record
   `AC-n=<command or file>: <result>` as `--evidence`; a criterion you could not drive gets a test and a stated reason.
4. **Maintain.** After each implemented CR and on a routine: rerun each entry's "Driving it", fix drift, add new
   journeys, delete entries of superseded ones, and record new gotchas.

## Output Contract

- Per criterion: met or not met, the evidence line, and what could not be verified and why.
- Feature map files changed, and any remaining `FEATURE_MAP_*` warning.
- The close. Run each replay yourself first (`CLI <args>`, exit code 0) so the close does not fail with
  `CR_REPLAY_FAILED`. When every criterion is met and each one has a replay that passed (none waived), the agent that
  owns the CR commits the implementation first (`Change-Request: CR-XXXX`; the agent close refuses while files outside
  `changes/` are uncommitted), then closes it itself (`change close CR-XXXX --by agent --met all --replay "AC-1=<args>" …`,
  one `--replay` per criterion) and commits the close. Otherwise give the exact close command for the user:
  `!agd change close CR-XXXX --met AC-1,AC-2 --replay "AC-1=<control CLI args>" --evidence "AC-2=<file>: <result>"`
  (`--replay` for what the control CLI proves, `--evidence` for the rest; add `--waived AC-3 --reason "AC-3=<why>"`
  for what was not delivered).

## References

- `docs/verification.md` in the agd repository: control CLI contract, feature map format, proof bar.
