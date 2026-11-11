---
name: engineering-bootstrap
description: >
  Establish (or re-establish) the engineering baseline before feature work: product brief,
  requirements (PRD), business rules, user journeys, UX, architecture, ADRs, component map,
  contracts, epics and user stories. Use for a new project, for an existing codebase without
  trustworthy documentation, or when the baseline is not yet accepted. Run by the agd
  agent inside an open design window, or by the optional design agents (agd-analyst,
  agd-architect), with BMAD; ends with a change request for human approval.
---

# Engineering bootstrap

The baseline is designed once with engineering rigor, approved by a human and then treated as the
source of truth by every implementation agent. Use the strongest reasoning models (roles
`requirements` and `architecture`).

## 0. Open the change request and size the documentation

```bash
node .engineering/agd/agd.mjs change new "Initial engineering baseline" --type structural --scope "src/**,tests/**"
node .engineering/agd/agd.mjs docs --expect <signals the product will have, e.g. has_api,has_database,has_pii>
```

As the `agd` agent, ask the user to open the design window (`!agd change design CR-XXXX`) and wait:
`docs/` cannot be edited before that. `--scope` lists the paths the bootstrap authorizes for implementation.

The documentation report (skill `engineering-docs`) is the checklist of this bootstrap: produce exactly the
documents it requires for the project's level and risks, no more. The sections below say how.

## 1. Product and requirements (agd in the design window, or agd-analyst; BMAD)

| Step | BMAD skill | Writes |
|---|---|---|
| Frame the problem | `bmad-forge-idea` / `bmad-brainstorming` / `bmad-deep-recon` | (conversation) |
| Product brief | `bmad-product-brief` (or `bmad-prfaq`) | `docs/design/brief/` |
| Requirements | `bmad-prd` (create, then validate) | `docs/design/prd/prd.md` |
| UX (if there is a UI) | `bmad-ux` | `docs/design/ux/` |
| Business rules | write directly | `docs/product/business-rules.md` |

Business rules, one per heading: `## BR-1: <rule>` with `- Status: accepted`, rationale, example and
exceptions, referencing the FRs they constrain.

For an **existing codebase**: reverse-engineer facts from code, tests, schemas and configs first;
mark inferred statements as assumptions (`[ASSUMPTION: …]` in BMAD documents, `Status: proposed`
for rules) and list open questions. Never present inferences as decisions.

## 2. Architecture (agd in the design window, or agd-architect; BMAD)

- `bmad-architecture` → `docs/design/architecture/` (the architecture spine).
- One ADR per significant decision in `docs/architecture/adr/ADR-NNNN-*.md` (front matter `id`,
  `title`, `status: accepted`, `supersedes`), with context, options, decision, consequences and how it
  is verified.
- `docs/architecture/components.json`: map code paths to the IDs they implement, e.g.
  `{ "id": "alert-triage", "paths": ["src/triage/**"], "refs": ["FR-3", "BR-1", "ADR-0002"] }`.
  This lets implementation agents load only what governs the files they touch.
- Contracts (ports, APIs, events) in `docs/contracts/`.
- Executable rules in `docs/architecture/rules.json` for every structural ADR, e.g.
  `{ "id": "AR-1", "adr": "ADR-0002", "description": "The detection core never depends on adapters",
  "from": ["src/core/**"], "forbid_paths": ["src/adapters/**"], "forbid_modules": ["sqlalchemy*"] }`.
  Run `node .engineering/agd/agd.mjs arch check`. On an existing codebase, put the files that already violate
  a rule in its `"except": [...]` list (explicit, reviewable debt) and record it in the change request,
  instead of weakening the rule; new code is held to the rule from day one.

## 3. Stories (agd in the design window, or agd-analyst; BMAD)

`bmad-create-epics-and-stories` → `docs/design/epics.md`. Stories reference the FRs they deliver.
They are part of the baseline: implementation follows them, it does not rewrite them.

## 4. Review loop

Run `node .engineering/agd/agd.mjs docs` (nothing required may be missing) and
`node .engineering/agd/agd.mjs verify`, and fix every error. Use `bmad-review` /
`bmad-party-mode` to challenge the design, and recommend an independent review by `agd-reviewer`
(different model family). Summarize for the user: key decisions, open questions, risks.

## 5. Hand over

The human accepts the baseline (v1.0.0):

```text
!agd change approve CR-XXXX        (OpenCode shell mode; or `agd change approve CR-XXXX` in a terminal)
```

and merges the design PR. Feature implementation starts only after that.
