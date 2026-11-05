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
   | patch | Code is wrong w.r.t. the accepted baseline, small and local | Implement via ODD |
   | feature | New/changed behavior, rule, API or data | `engineering-change` skill, then stop |
   | structural | Architecture, boundaries, ADR, ownership, contracts | `engineering-change` skill, then stop |
   | conflict | Contradicts an accepted BR, ADR or contract | Report, propose CR, stop |

   When unsure between patch and feature, choose feature.

## Output (always produce this block)

```markdown
### Preflight report
- Request: <one sentence>
- Baseline: v<version>
- Classification: <question|patch|feature|structural|conflict>
- Governing items: FR-…, BR-…, NFR-…, ADR-…, CT-… (status of each)
- Conflicts: <none | item → why>
- Open change requests on the same items: <none | CR-… status>
- Assumptions / ambiguities: <none | list — ask instead of guessing>
- Authorization: <patch: none needed | CR-XXXX approved | CR needed → stopping>
- Acceptance criteria to prove: <bullets, each tied to an ID>
```

## Rules

- Never start implementation when the classification is feature, structural or conflict and
  there is no approved change request for it.
- An ID that does not exist in the baseline is new scope, not "implied".
- If normative sources disagree with each other, stop and report it.
- Pass this report (not the whole conversation) to ODD sub-agents as their contract.
