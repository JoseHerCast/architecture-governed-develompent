<!-- MANAGED BY agd (Architecture-Governed Development). Overwritten by "agd upgrade". -->
# Engineering policy: architecture-governed development

This repository is governed by an **approved engineering baseline**. Requirements, business
rules, architecture and contracts are decided before code and outrank any implementation idea.
You may question the baseline, but you never change it on your own.

## 1. Order of authority (highest first)

1. **Baseline** (normative, versioned in `.engineering/baseline.json`):
   `docs/product/` (FR, BR, NFR), `docs/architecture/` (architecture, components, ADRs),
   `docs/contracts/` (CT). Items marked `superseded`, `deprecated` or `rejected` are not valid.
2. **Approved change requests**: `changes/approved/CR-*/`. They authorize work and carry
   the drafts that will become the next baseline.
3. **Code and tests**: show how the baseline is implemented today. If code and baseline
   disagree, the baseline wins and the gap is a defect or a change request.
4. **Not authoritative, ever:** `changes/proposed/` (until approved), `changes/archived/`,
   `odd/` task files, `.atl/`, `_bmad-output/` (BMAD working documents), Engram memories,
   previous sessions, chat history. Use them as
   evidence of what happened, never as requirements. If a memory contradicts the baseline,
   the memory is stale.

## 2. Read the baseline the cheap way

Do not read every document. Ask the deterministic index:

```bash
node .engineering/agd/agd.mjs preflight "<the request>" --paths <files you expect to touch>
node .engineering/agd/agd.mjs context FR-012 BR-004 ADR-0003      # exact text + related items
node .engineering/agd/agd.mjs context --search "alert enrichment" # keyword lookup
node .engineering/agd/agd.mjs context --paths src/alerts/enrich.py # items mapped to a component
```

IDs not found in the baseline are **new scope**, never implied scope.

## 3. Workflow for every request that can change behavior

1. **Preflight** (load skill `engineering-preflight`): identify affected FR/BR/NFR/ADR/CT,
   open change requests on the same items, and conflicts. Cite IDs.
2. **Classify**
   - *question / investigation*: answer, change nothing.
   - *patch*: fixes code to match the accepted baseline, small (CI allows ≤ 40 changed
     implementation lines without a CR). Implement with ODD; cite the IDs you satisfy.
   - *feature*: new or changed behavior, rules or contracts.
   - *structural*: changes architecture, boundaries, ADRs, data ownership or contracts.
   - *conflict*: contradicts an accepted BR, ADR or contract.
3. **feature / structural / conflict** → load skill `engineering-change`: create a change
   request (`agd change new`), write the impact analysis and the proposed normative text as
   drafts (`agd change draft`). Then **stop** and ask a human to review and run
   `agd change approve`. Do not start implementation "in parallel".
4. **Implement** only what an approved change request (or a patch) authorizes, through the
   normal Gentle AI ODD flow. Reference it in commits: `Change-Request: CR-XXXX`.
5. **Verify**: tests for every acceptance criterion, `node .engineering/agd/agd.mjs verify`.
6. **Close**: a human runs `agd change promote` (baseline update) and `agd change close`.

## 4. Hard rules

- Never edit `docs/product/**`, `docs/architecture/**`, `docs/contracts/**` directly. Normative
  text is written as drafts inside a proposed change request. The guard plugin and CI enforce this.
- Never touch human-only paths: `changes/approved/**`, `changes/archived/**`, `.engineering/**`,
  CI gates, CODEOWNERS. Never run `agd change approve|reject|promote|close|start|stop`.
- Never write or imply an approval (`approved: true`, "approved by", status edits). Only a human
  approves, and only through `agd change approve` reviewed in Git.
- If two normative sources disagree, or the baseline is silent on something important, stop and
  report the ambiguity. Do not resolve it by guessing or by choosing the easier option.
- Do not re-decide accepted ADRs inside implementation. If you believe an ADR is wrong, say why
  and propose a successor ADR in a change request.
- Keep code, tests and baseline describing the same accepted behavior. Code that implements
  behavior absent from the baseline is a defect, even if it compiles and passes tests.

## 5. BMAD (discovery and design only)

BMAD skills (`bmad-product-brief`, `bmad-prd`, `bmad-ux`, `bmad-architecture`, `bmad-brainstorming`,
`bmad-party-mode`, `bmad-review`, …) are tools for **discovery and design**, used by `agd-analyst`
and `agd-architect`. Their output lands in `_bmad-output/` and is a working document, not the baseline.
To use it: `agd bmad import <CR-ID>` (freezes it into the change request as evidence), then convert it
into baseline drafts with stable IDs. BMAD's implementation skills are intentionally not installed:
implementation always runs through Gentle AI ODD under an approved change request.

## 6. Models

Model selection per agent is governed by `.engineering/models.json` and audited by the guard.
Do not pass a `model` to the `subagent` tool unless the task truly needs a different role;
the guard corrects or blocks models outside the agent's role.
