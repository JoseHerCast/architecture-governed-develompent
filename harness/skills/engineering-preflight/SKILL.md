---
name: engineering-preflight
description: >
  Mandatory first step before planning or implementing any change to behavior, code, data,
  APIs or configuration in an architecture-governed repository. Reads only the relevant parts
  of the approved baseline (requirements, business rules, NFRs, ADRs, contracts), detects
  conflicts and open change requests, and classifies the request as question, patch, feature,
  structural or conflict. Use it before delegating any ODD work.
---

# Engineering preflight

Goal: prove you understand what the approved baseline says about this request **before**
anyone plans or writes code. Spend tokens on the relevant items only.

## Steps

1. Run the deterministic preflight (it does not modify anything):

   ```bash
   node .engineering/agd/agd.mjs preflight "<request in one sentence>" --paths <likely files>
   ```

2. Read the exact normative text of every candidate it lists, plus anything you suspect:

   ```bash
   node .engineering/agd/agd.mjs context <IDs...>
   node .engineering/agd/agd.mjs context --search "<domain terms>"
   ```

   Do not substitute ODD task files, Engram memories or archived changes for this step.
   They are history, not requirements.

3. Check the code only where needed to confirm current behavior (targeted reads, no sweeping).

4. Classify the request:

   | Class | Meaning | Next |
   |---|---|---|
   | question | No change requested | Answer with citations |
   | patch | Code is wrong w.r.t. the accepted baseline, small and local (at most 40 changed implementation lines, `change_control.trivial_max_changed_lines`) | Implement via ODD, cite the IDs; a larger fix needs an approved `--type patch` CR with a scope |
   | authorized | An approved change request covers it | Implement via ODD with `Change-Request: CR-XXXX` |
   | design needed | New/changed behavior, rule, story, UX, API, data, boundary or ADR; or the work cannot be done without deviating from the architecture | `engineering-change` skill, then **stop** and ask the user to open a design window (`!agd change design CR-XXXX`) |
   | conflict | The request contradicts an accepted BR, ADR, story or contract | Report it, open a CR, **stop** |

   When unsure between patch and design needed, choose design needed. `docs/` changes only inside a
   change request: while the user keeps its design window open, or through the optional design agents
   (`agd-analyst`, `agd-architect`). Never open the window yourself.

## Output (always produce this block)

```markdown
### Preflight report
- Request: <one sentence>
- Baseline: v<version>
- Classification: <question|patch|authorized|design needed|conflict>
- Governing items: FR-…, BR-…, NFR-…, ADR-…, CT-… (status of each)
- Conflicts: <none | item → why>
- Open change requests on the same items: <none | CR-… status>
- Assumptions / ambiguities: <none | list — ask instead of guessing>
- Authorization: <patch: none needed | CR-XXXX approved | CR needed → stopping>
- Acceptance criteria to prove: <bullets, each tied to an ID>
```

## Rules

- Never start implementation when the classification is design needed or conflict and there is
  no approved change request for it. Never work around the architecture to "make it fit".
- An ID that does not exist in the baseline is new scope, not "implied".
- If normative sources disagree with each other, stop and report it.
- Pass this report (not the whole conversation) to ODD sub-agents as their contract.
