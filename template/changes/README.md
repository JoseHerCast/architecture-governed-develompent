# Change requests

| Folder | Who writes | Meaning |
|---|---|---|
| `proposed/` | agents and humans | Analysis + drafts awaiting review. Not authoritative. |
| `approved/` | humans only (`agd change approve`) | Authorizes implementation and promotion. |
| `archived/` | humans only (`agd change close/reject`) | History. Not authoritative. |

Lifecycle: `change new` → `change draft` / `change adr` → review → `change approve` →
`change promote` (drafts become the baseline, version bump) → implementation via ODD with
`Change-Request: CR-XXXX` → `change close`.
