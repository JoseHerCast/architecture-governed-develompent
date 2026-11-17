---
name: engineering-change
description: >
  Open or carry out a change request (CR) when a request needs a design change: new or changed
  behavior, business rule, user story, UX, API, data, architecture boundary or ADR, or when
  implementation cannot proceed without deviating from the approved architecture. Implementation
  agents use it to stop with an impact analysis and ask the user to open a design window; inside
  that window (or as the optional design agents agd-analyst, agd-architect) it redesigns the
  baseline in docs/ for human approval.
---

# Engineering change request

The baseline changes only through a change request that a human approves, and the way to change it
is the design window: the user types `agd change design CR-XXXX`, you edit `docs/` directly, the
user reviews the digest and approves. Whether that window is open decides what you do.

## 1. Create the change request (everyone)

```bash
node .engineering/agd/agd.mjs change new "<short title>" --type feature|structural|patch \
  --affects FR-12,BR-4,ADR-0003 --introduces FR-20 --risk low|medium|high \
  --scope "src/billing/**,tests/billing/**"   --criteria "FR-20,BR-4: A duplicate alert is never escalated." --criteria "NFR-2: Enrichment adds less than 200 ms at p95."
```

`--scope` lists the paths the change authorizes for implementation. Every change request needs it
to be approved (`CR_SCOPE_MISSING`), and CI rejects implementation outside it.

Fill `changes/proposed/CR-XXXX-*/change.md`: the request (quoted), the preflight table of affected
IDs with their status, conflicts with the accepted baseline, the proposal, alternatives with
trade-offs, testable acceptance criteria, the verification plan and implementation notes for ODD
(components, sequencing, what NOT to touch).

Acceptance criteria have a strict format, one per line and nothing else in that section:

```markdown
## 6. Acceptance criteria
- AC-1 [FR-20, BR-4]: A duplicate alert is never escalated.
- AC-2 [NFR-2]: Enrichment adds less than 200 ms at p95.
```

A stable ID (`AC-n`, never renumbered), the baseline IDs that govern it (existing, or introduced by this
change request) and one testable statement. `--criteria "FR-20,BR-4: text"` on `change new` writes these
lines for you (repeat the flag, or separate criteria with `;`). `agd verify` warns while a proposed change
request has malformed or missing criteria, no scope, or open questions.

Questions only the user can answer go in the `open_questions` front-matter list, one item each
(`open_questions: ["Which feed is the source of truth?"]`); ask them one at a time, each with a recommended
answer when there is one, and remove each once answered. Approval is refused while the list is not empty (`CR_OPEN_QUESTIONS`). A `feature` or `structural` change request without one is
not approved (`CR_ACCEPTANCE_MISSING`); an unknown or inactive ID fails with `CR_ACCEPTANCE_UNKNOWN_ID`,
any other line in the section with `CR_ACCEPTANCE_MALFORMED`. After approval,
`node .engineering/agd/agd.mjs plan CR-XXXX` prints the work order built from these lines
(`CR-XXXX/AC-n`, governing IDs with file and line, components, scope, checks): implementers receive
that text, not a summary. The human closes with `agd change close CR-XXXX --met … --waived …`,
stating every criterion.

`--type`: `patch` (defect fix or clarification, no behavior change in the design; the only type that
can be approved without a baseline change), `feature` (new/changed behavior, rules, stories),
`structural` (architecture, boundaries, ADRs, data ownership, contracts).

## 2a. No design window open (any agent except agd-analyst / agd-architect)

You cannot change `docs/` yet, and you must not work around the design. After writing `change.md`:

- Stop implementing. Do not leave half-done workarounds in the code. An architecture-rule denial
  (`AGD_ARCHITECTURE_VIOLATION`) is a signal to use the existing ports, or to stop here; never to bypass it.
- Tell the user, briefly (2-4 lines): the CR id, what in the design must change and why, and ask
  them to choose: open the design window by typing in OpenCode's shell mode
  `!agd change design CR-XXXX`, or keep exploring the idea first. Then **stop and wait**; never
  open the window yourself. (Selecting `agd-architect` or `agd-analyst` remains an alternative.)
- If you are a Gentle AI subagent, return this to the agent that delegated to you instead.
- Put proposed wording in the "Proposal" section of `change.md`. Do not create drafts: they belong
  to the alternative flow below and are never mixed with a window.

## 2b. Design window open for this CR (or you are agd-analyst / agd-architect)

Edit the baseline directly, inside this change request; ask the user clarifying questions one at a time, each
with a recommended answer when there is one:

- Requirements, journeys, stories, UX: BMAD `bmad-prd` (update mode, `docs/design/prd/prd.md`),
  `bmad-create-epics-and-stories` (`docs/design/epics.md`), `bmad-ux` (`docs/design/ux/`).
- Architecture: `bmad-architecture` (`docs/design/architecture/`), plus a successor ADR in
  `docs/architecture/adr/` with `supersedes: [ADR-…]` for any decision you change, an updated
  `docs/architecture/components.json`, and the matching rules in `docs/architecture/rules.json`.
- Business rules: `docs/product/business-rules.md` (`## BR-N: …`).
- Keep IDs stable: never renumber or reuse. To change an item's meaning, mark the old one
  `Status: superseded` with `Superseded-by:` and add a new one. List every new ID in the CR's
  `introduces`.
- Editing the text of an accepted item requires its ID in the CR's `affects`
  (`ID_REWRITTEN_WITHOUT_AFFECTS` otherwise), and the approval will ask the human to acknowledge it.
- Edit `docs/` directly. `agd change draft|adr` fail while a window is open (`DESIGN_WINDOW_OPEN_USE_DOCS`).

Then:

```bash
node .engineering/agd/agd.mjs verify
node .engineering/agd/agd.mjs change digest CR-XXXX
```

The digest is what the human approves: IDs added, changed and rewritten, architecture rules added,
removed or changed, `except` entries added, and the files accepted. Hand over with the CR id, what
changed, the main trade-off and every attention item the digest lists, and ask the user to run
`!agd change digest CR-XXXX` and then accept by typing in OpenCode's shell mode
`!agd change approve CR-XXXX` (human only; it bumps the baseline version and closes the window; it
accepts every baseline file changed since the window opened and names the ones edited outside the agent). With attention items (rewritten items, removed or
changed rules, added `except`) the approval fails with `APPROVAL_NEEDS_ACK` until the user repeats
it with `--ack`; that decision is the user's, never suggest it as a formality. Then stop and wait. Implementation starts only after the approval: design and code may share one branch
and PR as long as the approval commit (docs + change request + baseline.json) comes before every
implementation commit; CI refuses implementation committed before it (`IMPLEMENTATION_BEFORE_APPROVAL`).
Projects with `change_control.require_prior_approval: true` instead require the design PR to be merged first.

## Alternative without a design window: drafts

Only when no window is used for this change request (for example the human edits offline):
`agd change draft CR-XXXX <normative-file>` and `agd change adr CR-XXXX "<title>"` copy the proposed
text into the CR's `drafts/`; the human runs `agd change approve` and then `agd change promote`
(same digest, same `--ack`). One change request uses the window or drafts, never both
(`CR_MIXED_DRAFTS_AND_WINDOW`).

## Quality bar

- Business rules first, then architecture, then contracts, then implementation notes.
- Every acceptance criterion is testable and cites an ID.
- Name what gets superseded. Silence about an affected ADR is a defect.
- Prefer the smallest change to the baseline that satisfies the request.
- Do not write implementation code in this skill.
