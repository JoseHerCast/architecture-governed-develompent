---
name: engineering-docs
description: >
  Decide which documentation this project needs now, by size and by what it does (UI, API, database,
  auth, personal data, deployment, integrations), using the standard catalog: level 1 essentials for
  every project, level 2 when it grows, level 3 at scale or when declared critical. Use at bootstrap,
  when the user asks what documentation is missing or enough, when verify or preflight reports
  DOC_MISSING / DOC_LEVEL_UP, or before a large feature.
---

# Engineering documentation (happy path)

The goal is *proportional* documentation: everything a project of this size and risk needs, nothing
it does not. The assessment is deterministic; your job is to explain it and act on it.

## 1. Assess

```bash
node .engineering/agd/agd.mjs docs
```

For a project that has no code yet, declare what it will have so the plan is right from day one:

```bash
node .engineering/agd/agd.mjs docs --expect has_api,has_database,has_auth,has_pii,has_ui,has_events,has_deployment
```

(only the signals that apply). The report gives the level and why, the documents that apply with the
reason for each (level or risk signal), which are missing, and what comes at the next level.

## 2. Explain it to the user in plain words

- Level 1 and nothing missing: *"Proyecto pequeño: con esto basta por ahora."* Name what would trigger more.
- Missing documents: list them by priority (level 1 first, then risk-driven ones such as security or
  data model), one line each on *why it matters for this project*.
- Level went up (`DOC_LEVEL_UP`): *"El proyecto creció (motivo); ahora conviene definir X e Y."*
- Never pad: do not propose documents the assessment does not require, unless the user asks.

## 3. Create the missing documents (agd with an open design window, or design agents)

Inside a change request (`agd change new "Documentation for level N" --type patch|feature --scope <paths>`)
whose design window the user opened (`!agd change design CR-XXXX`):

- With BMAD where the report says so (`bmad-product-brief`, `bmad-prd`, `bmad-ux`, `bmad-architecture`,
  `bmad-create-epics-and-stories`).
- Otherwise from the template: `node .engineering/agd/agd.mjs docs new <key>`, then fill it with real
  content for this project (no placeholders left; mark assumptions).
- ADRs: a new `docs/architecture/adr/ADR-NNNN-<title>.md` (front matter as in that folder's README);
  architecture rules: `docs/architecture/rules.json`.

Write facts from the code and the user, not generic prose. Short and true beats long and vague.

## 4. Close

Run `node .engineering/agd/agd.mjs docs` and `node .engineering/agd/agd.mjs verify`, then hand over:
the user reviews `!agd change digest CR-XXXX` and accepts with `!agd change approve CR-XXXX`. Approval records the documentation level in the
baseline, so later growth is detected automatically.

Without an open design window (and not being a design agent) you cannot create documents. If the work you are doing reveals a missing one
(for example a new database), mention it in your preflight report and suggest `/documentacion`.
