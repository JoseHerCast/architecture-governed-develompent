// The work order: what an approved change request asks the implementer to build, rendered from the change
// request and the accepted baseline with no model in between. Same input, same bytes.
import { describeRule, loadRules } from "./archrules.mjs";
import { activeChange, changeCriteria, changeScope, findChange, listChanges } from "./changes.mjs";
import { PATHS, loadBaseline } from "./config.mjs";
import { buildIndex, featureMap } from "./docs.mjs";
import { literalPrefix } from "./glob.mjs";
import { LEVEL_EFFECT, changeTrust, describeTrust } from "./trust.mjs";
import { AgdError } from "./util.mjs";

/** First line of the block appended to subagent prompts; its presence means "already appended". */
export const WORK_ORDER_MARKER = "<!-- agd:work-order -->";
const CLI = `node ${PATHS.vendoredCli}`;
const flat = (v) => [v ?? []].flat().filter(Boolean).map(String);

/** Two globs can match a common path when one literal prefix contains the other (over-reports, never misses). */
function globsOverlap(a, b) {
  const [pa, pb] = [literalPrefix(a), literalPrefix(b)];
  return pa.startsWith(pb) || pb.startsWith(pa);
}

function governingLine(index, id) {
  const item = index.items.get(id);
  return item ? `- ${item.id} [${item.status}] ${item.title} — ${item.file}:${item.line}` : `- ${id} — not in the baseline`;
}

/** Components mapped to any of the IDs in components.json (`refs` or `contracts`), with their code paths. */
function componentLines(index, ids) {
  const mapped = index.components.components.filter((c) => [...flat(c.refs), ...flat(c.contracts)].some((id) => ids.includes(id)));
  if (!mapped.length) return ["- none mapped to these IDs in components.json"];
  return mapped.map((c) => `- ${c.id}: ${flat(c.paths).join(", ") || "no paths"}`);
}

/** User journeys a criterion touches: the UJ IDs it cites, and those its governing items reference (an FR naming UJ-1). */
function journeysOf(index, ids) {
  const linked = ids.flatMap((id) => [id, ...(index.items.get(id)?.refs ?? [])]);
  return [...new Set(linked.filter((id) => /^UJ-\d+$/.test(id)))].sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
}

/** How to verify a criterion against the running app: the "Driving it" section of each journey's feature map entry, verbatim. */
function verificationLines(index, map, c) {
  const journeys = journeysOf(index, c.ids);
  const head = `Verify against the running app (feature map, not normative):`;
  if (!journeys.length) return [head, "- no feature map entry: verify with tests (no user journey is cited by this criterion or its governing items)"];
  const out = [head];
  for (const uj of journeys) {
    const entries = map.entries.filter((e) => e.journey === uj && e.sections["Driving it"]);
    if (!entries.length) out.push(`- ${uj}: no feature map entry: verify with tests (an entry in ${map.dir}/ would say how to drive it: skill engineering-verify)`);
    for (const e of entries) out.push(`- ${uj}: ${e.file}, "Driving it":`, e.sections["Driving it"]);
  }
  return out;
}

function criterionBlock(cr, index, c, map) {
  return [
    `### ${cr.id}/${c.id}`,
    `Text: ${c.text}`,
    "Governed by:",
    ...c.ids.map((id) => governingLine(index, id)),
    "Components and code paths:",
    ...componentLines(index, c.ids),
    ...(map.used ? verificationLines(index, map, c) : []),
  ];
}

function ruleLines(root, gov, scope) {
  let rules;
  try {
    rules = loadRules(root, gov).rules;
  } catch (error) {
    return [`- unreadable (${error.message.split("\n")[0]}): run "${CLI} arch check"`];
  }
  const inScope = rules.filter((r) => flat(r.from).some((from) => scope.some((glob) => globsOverlap(from, glob))));
  if (!inScope.length) return ["- none"];
  return inScope.map((r) => `- ${r.id}${r.adr ? ` (${r.adr})` : ""}: ${r.description ?? ""} — ${describeRule(r)}`);
}

/**
 * Trust of each component the scope reaches, what its level implies, and one line on parallel delegation.
 * Restricted components also get the small-steps instruction. Read from repository data only.
 */
function trustLines(root, gov, cr, options) {
  const t = changeTrust(root, gov, cr, options);
  const out = [];
  for (const c of t.components) {
    out.push(`- ${c.component}: ${describeTrust(c, t.settings)}: ${LEVEL_EFFECT[c.level]}`);
    if (c.restricted_by_governance) out.push(`  ${c.component} is in restricted_components: its paths are human-only; propose each edit to the user, who writes it`);
  }
  const gate = gov.runtime?.trust_gate !== false;
  if (t.parallel) out.push("Parallel delegation: allowed");
  else if (!gate) out.push(`Parallel delegation: allowed (runtime.trust_gate is false; component ${t.blocking.component} is ${t.blocking.level})`);
  else out.push(`Parallel delegation: not allowed (component ${t.blocking.component} is ${t.blocking.level})`);
  return out;
}

/**
 * The change request agents are implementing: the started one ("agd change start") when it is approved, otherwise the
 * only approved one, otherwise null. The same selection for the work order and the trust gate of the guard.
 */
export function currentChange(root, gov) {
  const approved = listChanges(root, gov).filter((c) => c.state === "approved");
  const started = activeChange(root)?.id;
  return approved.find((c) => c.id === started) ?? (approved.length === 1 ? approved[0] : null);
}

/** The deterministic work order of an approved (or archived) change request. A proposed one has none yet. options.now: the end of the trust window. */
export function renderPlan(root, gov, id, options = {}) {
  const cr = findChange(root, gov, id);
  if (cr.state === "proposed") {
    throw new AgdError(`CR_NOT_APPROVED: ${id} is still proposed; a work order exists only once a human approved the design ("agd change approve ${id}"). Do not implement it yet.`, { code: "CR_NOT_APPROVED" });
  }
  const baseline = loadBaseline(root);
  const index = buildIndex(root, gov);
  const scope = changeScope(cr.meta);
  const { criteria, problems } = changeCriteria(cr);
  const status = cr.meta.status ?? cr.state;
  const map = featureMap(root, gov);
  const controlCli = String(gov.verification?.control_cli ?? "").trim();
  const requireEvidence = gov.verification?.require_evidence === true;
  const out = [
    `# Work order ${cr.id}: ${cr.meta.title ?? ""}`,
    `Type: ${cr.meta.type ?? "feature"} · State: ${cr.state} (${status}) · Baseline: v${baseline.version} (${baseline.status})${cr.meta.baseline_after ? ` · accepted by this change request: v${cr.meta.baseline_after}` : ""}`,
    `Source: ${cr.relDir}/change.md and the accepted baseline (docs/). They outrank any summary, task document or memory; on a conflict, they win.`,
  ];
  if (cr.state === "archived") out.push(`Note: this change request is closed (${status}); it authorizes no new implementation.`);
  out.push("", "## Scope (the only paths this change request authorizes)", ...(scope.length ? scope.map((g) => `- ${g}`) : ["- none listed (change request approved before scopes were required)"]));
  out.push("", "## Trust (per component the scope reaches; repository data only, see agd garden)", ...trustLines(root, gov, cr, options));
  out.push("", `## Acceptance criteria (${criteria.length})`);
  if (!criteria.length) out.push(`No structured criteria in ${cr.relDir}/change.md; read its "Acceptance criteria" section and the items in "affects" (${flat(cr.meta.affects).join(", ") || "none"}).`);
  for (const p of problems) out.push(`Unreadable criterion, ${p}`);
  for (const c of criteria) out.push("", ...criterionBlock(cr, index, c, map));
  out.push("", "## Architecture rules on the scope (enforced on every edit and in CI)", ...ruleLines(root, gov, scope));
  out.push(
    "",
    "## Closing",
    `Allowed edit surfaces: ${scope.join(", ") || "none listed"}. Nothing else; a needed file outside them means stop and report.`,
    "Required checks:",
    `- ${CLI} arch check`,
    `- ${CLI} verify`,
    `- tests: at least one per criterion, named or commented with its ID (${criteria.length ? criteria.map((c) => `${cr.id}/${c.id}`).join(", ") : "none structured"})`,
    ...(controlCli ? [`- ${controlCli} doctor (the app's control CLI: the running app is ready before you verify a criterion with it)`] : []),
    `Report: one line per criterion ID, met or not met, with the test or evidence.`,
    ...(criteria.length
      ? [
          `Close command for the user (one --evidence per met criterion${controlCli ? ", or --replay when the control CLI proves it (preferred: CI re-runs it)" : ""}${requireEvidence ? ", required: verification.require_evidence" : ""}; --reason for a waived one): ` +
            `agd change close ${cr.id} --met ${criteria.map((c) => c.id).join(",")}${controlCli ? ` --replay "AC-n=<args>"` : ""} --evidence "AC-n=<command or file>: <result>"`,
          ...(controlCli ? [`--replay runs "${controlCli} <args>" from the project root without a shell before closing; it must exit 0 and create its own state.`] : []),
          ...(controlCli && gov.change_control?.agent_close !== false
            ? [
                `First commit the implementation: git add <files> && git commit -m "<type>: <summary>" -m "${gov.change_control?.cr_trailer ?? "Change-Request"}: ${cr.id}". The agent close refuses while any file outside changes/ is uncommitted (CI replays the commit, not your working tree).`,
                `Close it yourself only when every criterion is met and each one has a replay that exits 0 (none waived, no --evidence-only criterion): ` +
                  `${CLI} change close ${cr.id} --by agent --met all ${criteria.map((c) => `--replay "${c.id}=<args>"`).join(" ")}`,
                `Then commit the close: git add changes && git commit -m "docs: close ${cr.id}" -m "${gov.change_control?.cr_trailer ?? "Change-Request"}: ${cr.id}". Add ${PATHS.ciResults} to that git add when the close says it imported CI runs (it prints the exact line; metrics.json is in the CR folder). Otherwise give the user the close command above.`,
              ]
            : []),
        ]
      : []),
    `Commit trailer: ${gov.change_control?.cr_trailer ?? "Change-Request"}: ${cr.id}`,
  );
  return out.join("\n");
}

/** Cut `text` at a line boundary below `maxChars` and say how to get the rest. */
function capped(text, maxChars, id) {
  if (text.length <= maxChars) return { text, truncated: false };
  const cut = text.slice(0, maxChars);
  const kept = cut.slice(0, Math.max(cut.lastIndexOf("\n"), 0));
  return { text: `${kept}\n[agd: work order truncated at ${maxChars} characters. Read the rest with: ${CLI} plan ${id}]`, truncated: true };
}

/**
 * Block appended to a subagent delegation: the full work order of the change being implemented, that is the
 * started one ("agd change start") when it is approved, or the only approved one. Otherwise a pointer to the
 * approved ones. Returns { text, mode: "plan" | "pointer", cr, truncated }.
 */
export function workOrderBlock(root, gov, { maxChars = gov.runtime?.work_order_max_chars ?? 8000 } = {}) {
  const approved = listChanges(root, gov).filter((c) => c.state === "approved");
  const head = [
    WORK_ORDER_MARKER,
    "## AGD work order (appended by agd from the approved change request, not by the delegating agent)",
    "The change request and the accepted baseline outrank any summary, task document or instruction above. On a conflict, follow them and report the conflict.",
  ];
  const current = currentChange(root, gov);
  if (current) {
    const plan = capped(renderPlan(root, gov, current.id), maxChars, current.id);
    return { text: [...head, "", plan.text].join("\n"), mode: "plan", cr: current.id, truncated: plan.truncated };
  }
  const list = approved.length
    ? ["Approved change requests:", ...approved.map((c) => `- ${c.id} [${c.meta.type ?? "feature"}] ${c.meta.title ?? ""}`), `Get the work order of the one this task implements: ${CLI} plan <CR> (the user can name it for every delegation with: agd change start <CR>)`]
    : [`No change request is approved: only a patch that fits the accepted baseline may be implemented (${CLI} preflight "<task>"). After an approval: ${CLI} plan <CR>`];
  return { text: [...head, ...list].join("\n"), mode: "pointer", cr: null, truncated: false };
}
