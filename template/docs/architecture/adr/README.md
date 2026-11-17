# Architecture decision records

One file per decision: `ADR-NNNN-short-title.md`, with front matter:

```markdown
---
id: ADR-0002
title: Use ports and adapters for the detection core
status: accepted          # proposed | accepted | deprecated | superseded | rejected
date: 2026-11-05
change: CR-0001           # change request that introduced it
supersedes: []
superseded_by: null
enforcement: review-only  # only when no rule in ../rules.json can check the decision
---
```

Every accepted ADR is either enforced by at least one rule in `docs/architecture/rules.json`
(`"adr": "ADR-0002"`) or carries `enforcement: review-only`, which says a human review is the
only check. `agd verify` warns `ADR_WITHOUT_RULE` for an accepted ADR that has neither.

ADRs are written in this folder inside the design window of a change request
(`agd change design <CR-ID>`, opened by a human) and become part of the baseline when a human
approves it. Without a design window, `agd change adr <CR-ID> "<title>"` creates the ADR as a
draft that a human promotes. A superseded ADR stays in place for history; the index redirects
agents to its successor.
