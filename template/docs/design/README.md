# Design (BMAD)

Normative design documents written with BMAD by the design agents (`agd-analyst`, `agd-architect`).
One fixed location per document; Git and the change requests are the history, never dated copies.

| Document | Path | BMAD skill |
|---|---|---|
| Product brief | `brief/` | `bmad-product-brief` |
| PRD (FR-N, NFR-N, UJ-N) | `prd/prd.md` | `bmad-prd` |
| UX (DESIGN.md, EXPERIENCE.md) | `ux/` | `bmad-ux` |
| Architecture spine | `architecture/` | `bmad-architecture` |
| Epics and user stories | `epics.md` | `bmad-create-epics-and-stories` |

Business rules (`docs/product/business-rules.md`), ADRs (`docs/architecture/adr/`), the component map
(`docs/architecture/components.json`) and contracts (`docs/contracts/`) complete the baseline.

Implementation agents (Gentle AI ODD) read these documents and must respect them; they cannot edit them.
Every change here belongs to a change request accepted by a human with `agd change approve`.
Files named `review-*.md`, `*validation*.md` and `*.memlog.md` are BMAD working notes, not baseline items.
