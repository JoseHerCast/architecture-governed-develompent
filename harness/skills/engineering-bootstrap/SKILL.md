---
name: engineering-bootstrap
description: >
  Establish (or re-establish) the engineering baseline of a project before feature work:
  product goals, functional requirements, business rules, non-functional requirements,
  architecture, components, ADRs and contracts. Use for a new project, for an existing codebase
  without trustworthy documentation, or when the baseline is not yet accepted. Produces the
  baseline as drafts of a change request (CR) for human approval.
---

# Engineering bootstrap

The baseline is written once with engineering rigor, approved by a human and then treated as
the source of truth. Use the strongest reasoning model available (role `architecture`).

## 1. Discover before writing (BMAD)

If BMAD is installed (`_bmad/` exists), run discovery with its skills instead of improvising:

| Step | BMAD skill | Typical agent |
|---|---|---|
| Frame the problem | `bmad-forge-idea` / `bmad-brainstorming` / `bmad-deep-recon` | agd-analyst |
| Product brief | `bmad-product-brief` (or `bmad-prfaq`) | agd-analyst |
| Requirements | `bmad-prd` (create, then validate) | agd-analyst |
| UX (if there is a UI) | `bmad-ux` | agd-analyst |
| Architecture | `bmad-architecture` | agd-architect |
| Challenge it | `bmad-review` / `bmad-party-mode` / `bmad-advanced-elicitation` | either |

BMAD writes to `_bmad-output/` (not normative). When the documents are good enough:

```bash
node .engineering/agd/agd.mjs change new "Initial engineering baseline" --type structural
node .engineering/agd/agd.mjs bmad import CR-XXXX
```

Without BMAD, elicit directly. Ask the user (batch the questions, max ~10, then iterate):
- Problem, users, goals, explicit non-goals.
- Core domain concepts and their lifecycle; invariants that must never break.
- Business rules: who may do what, when, with which limits; regulatory constraints.
- Quality attributes with numbers: latency, throughput, availability, security, privacy, cost.
- Integrations, data ownership, deployment constraints, team skills.

For an **existing codebase**: reverse-engineer facts from code, tests, schemas and configs first,
mark every inferred statement `Status: proposed` and list open questions. Never present
inferences as decisions.

## 2. Draft the baseline inside a change request

Convert the BMAD documents (now frozen under `changes/proposed/CR-XXXX-*/inputs/bmad/`) into the
baseline format. BMAD documents are input; the drafts are what gets approved.

```bash
node .engineering/agd/agd.mjs change new "Initial engineering baseline" --type structural   # if not created yet
node .engineering/agd/agd.mjs change draft CR-XXXX docs/product/requirements.md
node .engineering/agd/agd.mjs change draft CR-XXXX docs/product/business-rules.md
node .engineering/agd/agd.mjs change draft CR-XXXX docs/product/non-functional.md
node .engineering/agd/agd.mjs change draft CR-XXXX docs/architecture/architecture.md
node .engineering/agd/agd.mjs change draft CR-XXXX docs/architecture/components.json
node .engineering/agd/agd.mjs change adr CR-XXXX "<first architectural decision>"
```

Edit the copies under `changes/proposed/CR-XXXX-*/drafts/`. Conventions (the index parses them):

```markdown
## FR-001: Analysts can triage an alert
- Status: accepted
- Rules: BR-002
- Decisions: ADR-0002

Given … when … then …
```

- IDs: `FR-###`, `BR-###`, `NFR-###`, `CT-###`, `ADR-####`. Stable forever.
- Each FR has acceptance criteria. Each BR states the rule, its rationale and an example.
- Each NFR is measurable (number + unit + condition).
- `architecture.md`: context, containers/modules, boundaries (e.g. ports and adapters),
  data ownership, cross-cutting concerns, and which ADR justifies each choice.
- `components.json`: map code paths to the IDs they implement, so agents load only what matters.
- One ADR per significant decision with context, options, decision, consequences.

## 3. Review loop

Run `node .engineering/agd/agd.mjs verify`, fix every error, then summarize for the user:
key decisions, open questions, and risks. Recommend an independent review of the CR with the
`agd-reviewer` agent (different model family) before approval.

## 4. Stop

The human approves and promotes:

```bash
agd change approve CR-XXXX --by "<name>"
agd change promote CR-XXXX --by "<name>"   # writes docs/, accepts baseline v1.0.0
```

Feature work starts only after the baseline is accepted.
