---
name: engineering-change
description: >
  Open or carry out a change request (CR) when a request needs a design change: new or changed
  behavior, business rule, user story, UX, API, data, architecture boundary or ADR, or when
  implementation cannot proceed without deviating from the approved architecture. Implementation
  agents use it to stop and hand over with an impact analysis; design agents (agd-analyst,
  agd-architect) use it to redesign the baseline in docs/ for human approval.
---

# Engineering change request

The baseline changes only through a change request that a human approves. Who you are decides
what you do.

## 1. Create the change request (everyone)

```bash
node .engineering/agd/agd.mjs change new "<short title>" --type feature|structural|patch \
  --affects FR-12,BR-4,ADR-0003 --introduces FR-20 --risk low|medium|high
```

Fill `changes/proposed/CR-XXXX-*/change.md`: the request (quoted), the preflight table of affected
IDs with their status, conflicts with the accepted baseline, the proposal, alternatives with
trade-offs, testable acceptance criteria, the verification plan and implementation notes for ODD
(components, sequencing, what NOT to touch).

`--type`: `patch` (clarification, no behavior change), `feature` (new/changed behavior, rules,
stories), `structural` (architecture, boundaries, ADRs, data ownership, contracts).

## 2a. If you are an implementation agent (Gentle AI or any non-design agent)

You cannot change `docs/`, and you must not work around the design. After writing `change.md`:

- Stop implementing. Do not leave half-done workarounds in the code. An architecture-rule denial
  (`AGD_ARCHITECTURE_VIOLATION`) is a signal to use the existing ports, or to stop here; never to bypass it.
- Tell the user, briefly: the CR id, what in the design blocks the work, the options you see, and
  the next step: *"Continue with `agd-architect` (or `agd-analyst` for requirements/stories) to
  redesign CR-XXXX."*
- Optionally propose exact wording as drafts so the designer can start from it:
  `node .engineering/agd/agd.mjs change draft CR-XXXX docs/design/prd/prd.md`.

## 2b. If you are a design agent (agd-analyst, agd-architect)

Edit the baseline directly, inside this change request:

- Requirements, journeys, stories, UX: BMAD `bmad-prd` (update mode, `docs/design/prd/prd.md`),
  `bmad-create-epics-and-stories` (`docs/design/epics.md`), `bmad-ux` (`docs/design/ux/`).
- Architecture: `bmad-architecture` (`docs/design/architecture/`), plus a successor ADR in
  `docs/architecture/adr/` with `supersedes: [ADR-…]` for any decision you change, an updated
  `docs/architecture/components.json`, and the matching rules in `docs/architecture/rules.json`.
- Business rules: `docs/product/business-rules.md` (`## BR-N: …`).
- Keep IDs stable: never renumber or reuse. To change an item's meaning, mark the old one
  `Status: superseded` with `Superseded-by:` and add a new one.

Then:

```bash
node .engineering/agd/agd.mjs verify
```

and hand over to the human with the CR id, what changed, the main trade-off and the command that
accepts it, typed by the user in OpenCode's shell mode: `!agd change approve CR-XXXX` (human only; it bumps
the baseline version). The design PR
(docs + change request + baseline.json) is reviewed and merged before implementation starts.

## Quality bar

- Business rules first, then architecture, then contracts, then implementation notes.
- Every acceptance criterion is testable and cites an ID.
- Name what gets superseded. Silence about an affected ADR is a defect.
- Prefer the smallest change to the baseline that satisfies the request.
- Do not write implementation code in this skill.
