# Change requests

| Folder | Who writes | Meaning |
|---|---|---|
| `proposed/` | agents and humans | Impact analysis awaiting design and review. Not authoritative. |
| `approved/` | humans only (`agd change approve`) | Authorizes implementation inside its `scope`. |
| `archived/` | humans only (`agd change close/reject`) | History. Not authoritative. |

Lifecycle: `change new --scope …` → the human opens the design window (`change design CR-XXXX`) →
the agent edits `docs/` directly → `change digest` (what the approval accepts) → `change approve`
(baseline version bump; `--ack` when the digest lists attention items) → implementation via ODD
with `Change-Request: CR-XXXX` → `change close`.

Every change request lists the paths it authorizes (`scope`). A `--type patch` change request (a
defect fix that changes no design) may be approved without a baseline change.

Alternative when no design window is used: `change draft` / `change adr` put the proposed text in
the change request's `drafts/`, and `change approve` → `change promote` applies it. One change
request uses the window or drafts, never both.
