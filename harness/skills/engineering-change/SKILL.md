---
name: engineering-change
description: >
  Write a change request (CR) when a request is a feature, a structural change or conflicts with
  the approved engineering baseline. Produces the impact analysis and the proposed normative text
  as drafts under changes/proposed/, then stops for human approval. Use after engineering-preflight
  classifies a request as feature, structural or conflict, or when an ADR, business rule,
  requirement or contract must change.
---

# Engineering change request

You are preparing a decision for a human. Your job is engineering judgment and evidence, not
implementation. The baseline changes only after a human approves and promotes your drafts.

## Steps

1. Create the CR (agents may write under `changes/proposed/` only):

   ```bash
   node .engineering/agd/agd.mjs change new "<short title>" --type feature|structural|patch \
     --affects FR-012,BR-004,ADR-0003 --introduces FR-020 --risk low|medium|high
   ```

   For a large feature, discovery can use BMAD first (`bmad-prd` in update mode, `bmad-ux`,
   `bmad-architecture`), then `node .engineering/agd/agd.mjs bmad import CR-XXXX` to attach the result.

2. Fill every section of `changes/proposed/CR-XXXX-*/change.md`:
   request (quoted), preflight table, conflicts, proposal, alternatives with trade-offs,
   testable acceptance criteria, verification plan, implementation notes for ODD
   (components, sequencing, what NOT to touch).

3. Write the proposed normative text as drafts. Never edit `docs/` directly:

   ```bash
   node .engineering/agd/agd.mjs change draft CR-XXXX docs/product/requirements.md
   node .engineering/agd/agd.mjs change adr CR-XXXX "Use event sourcing for incidents"
   ```

   Then edit the copies under `changes/proposed/CR-XXXX-*/drafts/…`. Keep IDs stable:
   - New items get the next free ID; never reuse an ID.
   - Changing an item's meaning: mark the old one `Status: superseded` + `Superseded-by: <new>`,
     or for ADRs write a successor ADR with `supersedes: [ADR-…]`.
   - Update `docs/architecture/components.json` when code ownership or mapping changes.

4. Validate: `node .engineering/agd/agd.mjs verify` must report no errors for your CR.

5. **Stop.** Tell the user, briefly: the CR id, the decision needed, the main trade-off and the
   command they run after reviewing:

   ```bash
   agd change approve CR-XXXX --by "<name>"     # human only
   ```

## Quality bar

- Business rules first, then architecture, then contracts, then implementation notes.
- Every acceptance criterion is testable and cites an ID.
- Name what gets superseded. Silence about an affected ADR is a defect.
- Prefer the smallest change to the baseline that satisfies the request.
- Do not write code, tests or migrations in this step.
