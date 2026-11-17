<!-- MANAGED BY agd (Architecture-Governed Development). Overwritten by "agd upgrade". -->
# Engineering policy: architecture-governed development

This repository is governed by an **approved engineering baseline**: product design, requirements,
business rules, user stories, UX, architecture, decisions and contracts. Design comes first and
outranks any implementation idea. There are two kinds of work, and a human decides when design happens:

| Work | Who | May change the baseline (`docs/`)? |
|---|---|---|
| **Design / redesign** | The default agent `agd` while the user keeps a design window open (`agd change design CR-XXXX`), or the optional design agents `agd-analyst`, `agd-architect` (with BMAD skills) | Yes, inside a change request that a human approves |
| **Implementation** | `agd` delegating to Gentle AI ODD (`gentle-orchestrator`, `gentle-ai-*`, reviewers) and any other agent | **No.** It must respect the baseline |

Opening a design window (or selecting a design agent) is the human's explicit decision to design or
redesign. Implementation never "adjusts" the design on its own, not even slightly, not even when it would be easier.

## 1. Order of authority (highest first)

1. **Baseline** (`docs/`, version in `.engineering/baseline.json`):
   `docs/design/` (BMAD: brief, PRD with FR-N/NFR-N/UJ-N, UX, architecture spine, epics and stories),
   `docs/product/` (business rules BR-N), `docs/architecture/` (ADRs, `components.json`),
   `docs/contracts/` (CT). Items marked `superseded`, `deprecated` or `rejected` are not valid.
2. **Approved change requests**: `changes/approved/CR-*/`. They authorize implementation.
3. **Code and tests**: how the baseline is implemented today. If code and baseline disagree, the
   baseline wins and the gap is a defect or a change request.
4. **Not authoritative, ever:** `changes/proposed/` (until approved), `changes/archived/`, `odd/` task
   files, `.atl/`, `_bmad-output/`, BMAD working notes (`review-*.md`, `*.memlog.md`), Engram memories,
   previous sessions, chat history. Evidence of what happened, never requirements. If a memory
   contradicts the baseline, the memory is stale. The feature map (`docs/verification/features/`, set by
   `verification.feature_map_dir`) is not baseline either: it says how to reach and drive each user journey,
   agents keep it current without a design window (skill `engineering-verify`), and it never overrides `docs/`.
   Task documents (`odd/tasks/…`) are working plans: they quote the change request's acceptance criteria
   verbatim with their IDs (`CR-XXXX/AC-n`, from `agd plan CR-XXXX`) and add nothing normative. On any
   conflict between a task document and the change request or the baseline, the change request and the
   baseline win.

## 2. Read the baseline the cheap way

Do not read every document. Ask the deterministic index:

```bash
node .engineering/agd/agd.mjs preflight "<the request>" --paths <files you expect to touch>
node .engineering/agd/agd.mjs context FR-12 BR-4 ADR-0003          # exact text + related items
node .engineering/agd/agd.mjs context --search "alert enrichment"  # keyword lookup
node .engineering/agd/agd.mjs context --paths src/alerts/enrich.py # items mapped to a component
```

IDs not found in the baseline are **new scope**, never implied scope.

## 3. Implementation agents (Gentle AI ODD)

1. **Preflight first** (skill `engineering-preflight`): run `node .engineering/agd/agd.mjs preflight …`
   and identify the governing FR/BR/NFR/ADR/CT and stories, open change requests on them, and conflicts.
   This is enforced: the guard denies every file edit by implementation agents until a preflight ran in the
   session (sub-agents inherit it from the session that delegated to them). Pass the preflight report to
   sub-agents as their contract.
2. **Classify** the request:
   - *question*: answer, change nothing.
   - *patch*: makes code match the accepted baseline; small (CI allows ≤ 40 changed implementation
     lines without a change request, `change_control.trivial_max_changed_lines`). Implement and cite the
     IDs. A larger fix needs an approved `--type patch` change request; it may be approved without a
     baseline change, but like every change request it must list its `scope`.
   - *authorized work*: an approved change request covers it. Implement it with
     `Change-Request: CR-XXXX` in commits.
   - *design needed*: new or changed behavior, rule, story, UX, API, data, boundary or ADR, or the
     implementation cannot be done without deviating from the architecture.
3. **Design needed → stop.** Load skill `engineering-change`: create a change request with the impact
   analysis (`agd change new`), explain what must change in the design and why, and ask the user to open
   a design window by typing `!agd change design CR-XXXX` in OpenCode's shell mode (or to keep exploring).
   Then wait. The user may choose a design agent (`agd-analyst` / `agd-architect`) instead; never offer
   one as a way around the window. Do not edit `docs/`, do not
   implement a workaround, do not "temporarily" bypass an ADR.

## 4. Design work (design window, or agd-analyst / agd-architect, with BMAD)

1. Every design change belongs to a change request: `agd change new … --scope <paths>` first, impact
   analysis in its `change.md`, then edit `docs/` directly (with BMAD skills where they fit). Drafts
   (`agd change draft|adr` → `agd change promote`) are an alternative only when no design window is used;
   the two are never mixed in one change request.
2. Read the current baseline before changing it. Keep IDs stable; supersede instead of rewriting meaning.
   Record significant decisions as ADRs; keep `components.json` in sync with the architecture.
3. Finish with `node .engineering/agd/agd.mjs verify` and hand over to the human, who reviews
   `agd change digest CR-XXXX` and accepts the design with `agd change approve CR-XXXX` (baseline version
   bump; it accepts only the files recorded in the design window and closes it). Rewriting the text of an
   accepted item requires listing it in `affects`; rewritten items, removed or changed architecture rules
   and added `except` entries are attention items that the human acknowledges with `--ack`. Design agents never write implementation code; `agd` implements only after approval.

## 5. Proportional documentation

`node .engineering/agd/agd.mjs docs` says which documents this project needs now: level 1 essentials for
every project, level 2 when it grows (size, team, components, requirements), level 3 at scale or when
declared critical, plus documents required by risk signals (UI → UX, API → contracts, database → data
model, auth or personal data → security and privacy…). Design agents keep the baseline at its level
(skill `engineering-docs`); nobody pads it with documents it does not need. When verify reports
`DOC_LEVEL_UP`, tell the user the project grew and what it now needs.

## 6. Executable architecture

`docs/architecture/rules.json` turns structural ADRs into dependency rules ("files in `src/core/**` must not
import `src/adapters/**` or module `sqlalchemy*`"). They are checked on **every edit** (an edit that adds a
forbidden import is blocked with the rule and ADR it breaks) and in CI (`agd verify`, `agd arch check`).
Implementation respects them by using the ports/interfaces the architecture defines; changing a rule is a
redesign done inside a design window (or by `agd-architect`).

## 7. Hard rules (enforced by the guard plugin and CI)

- `docs/` is edited only inside an open design window or by the design agents; the CI rejects baseline changes
  without an approved change request. Only exception: the feature map directory (see section 1).
- No agent touches human-only paths: `changes/approved/**`, `changes/archived/**`, `.engineering/**`,
  CI gates, CODEOWNERS. No agent runs `agd change approve|reject|promote|close|start|stop|design`, `agd update`
  or `agd install`, not even wrapped in another command. When a human step is needed, tell the user the exact
  command to type in OpenCode's shell mode, e.g. `!agd change approve CR-0007`.
- Never write or imply an approval. Only a human approves, through `agd change approve`, reviewed in Git.
- If two baseline sources disagree, or the baseline is silent on something important, stop and report it.
- Code that implements behavior absent from the baseline is a defect, even if it compiles and passes tests.

## 8. Models

Model selection per agent is governed by `.engineering/models.json` and audited by the guard.
Do not pass a `model` to the `subagent` tool unless the task truly needs a different role;
the guard corrects or blocks models outside the agent's role.
