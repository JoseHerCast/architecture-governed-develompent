// Token-efficient retrieval of the normative baseline: agents ask for IDs, paths or keywords
// and get only the relevant, currently-valid sections instead of reading every document.
import { existsSync } from "node:fs";
import path from "node:path";
import { isNormativePath, loadBaseline } from "./config.mjs";
import { bodyHash, isActive } from "./docs.mjs";
import { acceptedFingerprints, activeChange, designWindow, listChanges } from "./changes.mjs";
import { fileSha256 } from "./util.mjs";
import { matchAny } from "./glob.mjs";
import { describeRule, loadRules } from "./archrules.mjs";
import { assessDocumentation } from "./docsplan.mjs";

const STOPWORDS = new Set(
  (
    "the and for with that this from into when then than must should shall will have has are was were not but all any " +
    "add new use using make need want please also each only more most other some such their them they what which while " +
    "para por con los las del una uno unos unas que como cuando debe deben esta este estos estas sobre entre desde hasta " +
    "pero sin más mas muy tambien también agregar nuevo nueva usar hacer quiero necesito favor cada solo sólo otro otra"
  ).split(/\s+/),
);

export function keywords(text) {
  return [
    ...new Set(
      text
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4 && !STOPWORDS.has(w)),
    ),
  ];
}

export function searchItems(index, query, { includeInactive = false, limit = 12 } = {}) {
  const terms = keywords(query);
  if (!terms.length) return [];
  const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const scored = [];
  for (const item of index.items.values()) {
    if (!includeInactive && !isActive(item)) continue;
    const title = norm(item.title);
    const body = norm(item.text);
    let score = 0;
    for (const t of terms) {
      if (title.includes(t)) score += 5;
      const hits = body.split(t).length - 1;
      score += Math.min(hits, 5);
    }
    if (score > 0) scored.push({ item, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id)).slice(0, limit);
}

export function componentsForPaths(index, paths) {
  return index.components.components.filter((c) => paths.some((p) => matchAny(p.replace(/\\/g, "/").replace(/^\.\//, ""), c.paths ?? [])));
}

/** Select items by id, plus one hop of references, honoring supersession. */
export function selectItems(index, ids, { depth = 1, includeInactive = false } = {}) {
  const selected = new Map();
  const missing = [];
  const redirected = [];
  let frontier = [...new Set(ids)];
  for (let level = 0; level <= depth && frontier.length; level++) {
    const next = [];
    for (const id of frontier) {
      if (selected.has(id) || id.startsWith("CR-")) continue;
      const item = index.items.get(id);
      if (!item) {
        if (level === 0) missing.push(id);
        continue;
      }
      if (!isActive(item) && !includeInactive) {
        redirected.push({ from: id, status: item.status, to: item.supersededBy });
        next.push(...item.supersededBy);
        continue;
      }
      selected.set(id, { item, direct: level === 0 });
      if (level < depth) next.push(...item.refs);
    }
    frontier = next;
  }
  return { selected: [...selected.values()], missing, redirected };
}

/**
 * Which items read from the working tree are not what a human accepted. Only an accepted baseline has
 * something to compare with (a draft one returns a labeller that marks nothing):
 * - a file an acceptance fingerprinted: its items are unapproved when the file differs from that fingerprint;
 * - a file no acceptance fingerprinted: an item is approved only as the ID registry of baseline.json knows it
 *   (same body hash; a registered ID without a hash, written by an older agd, cannot be told apart).
 * Returns { label(item) -> "UNAPPROVED" | "UNAPPROVED (pending CR-XXXX)" | null, warning(items) -> line | null }.
 */
export function approvalLabels(root, baseline = loadBaseline(root)) {
  if (baseline.status !== "accepted") return { label: () => null, warning: () => null };
  const accepted = acceptedFingerprints(baseline);
  const pending = designWindow(root)?.cr ?? null;
  const text = pending ? `UNAPPROVED (pending ${pending})` : "UNAPPROVED";
  const fileMatches = new Map();
  const unapproved = (item) => {
    if (item.file in accepted) {
      if (!fileMatches.has(item.file)) {
        const file = path.join(root, item.file);
        fileMatches.set(item.file, existsSync(file) && fileSha256(file) === accepted[item.file]);
      }
      return !fileMatches.get(item.file);
    }
    const known = baseline.ids?.[item.id];
    return !known || (Boolean(known.body_sha256) && known.body_sha256 !== bodyHash(item));
  };
  const label = (item) => (unapproved(item) ? text : null);
  const warning = (items) => {
    const files = [...new Set(items.filter(unapproved).map((i) => i.file))].sort();
    if (!files.length) return null;
    return (
      `> ⚠ UNAPPROVED text below${pending ? ` (pending ${pending})` : ""}: ${files.join(", ")} differ${files.length === 1 ? "s" : ""} from the accepted baseline v${baseline.version}. ` +
      `Items marked UNAPPROVED are not normative until a human approves them; do not implement against them.`
    );
  };
  return { label, warning };
}

export function renderContext(root, gov, index, { ids = [], query = "", paths = [], depth = 1, includeInactive = false, maxChars = 24000 }) {
  const baseline = loadBaseline(root);
  const approval = approvalLabels(root, baseline);
  const comps = paths.length ? componentsForPaths(index, paths) : [];
  const fromComponents = comps.flatMap((c) => c.refs ?? []);
  const fromSearch = query ? searchItems(index, query, { includeInactive }).map((s) => s.item.id) : [];
  const { selected, missing, redirected } = selectItems(index, [...ids, ...fromComponents, ...fromSearch], { depth, includeInactive });

  const out = [];
  out.push(`# Engineering baseline context`);
  const unapproved = approval.warning(selected.map((s) => s.item));
  if (unapproved) out.push(unapproved);
  out.push(`Baseline v${baseline.version} (${baseline.status}). Authority: this text is normative${unapproved ? ", except the items marked UNAPPROVED" : ""}. ODD tasks, Engram memories and archived changes are NOT.`);
  if (comps.length) {
    out.push(`\n## Components for the given paths`);
    for (const c of comps) out.push(`- **${c.id}**: ${c.description ?? ""} — refs: ${(c.refs ?? []).join(", ") || "none"}; contracts: ${(c.contracts ?? []).join(", ") || "none"}`);
  }
  const rules = loadRules(root, gov).rules.filter((r) => paths.some((p) => matchAny(p.replace(/\\/g, "/").replace(/^\.\//, ""), [r.from ?? []].flat())) || ids.includes(r.adr));
  if (rules.length) {
    out.push(`\n## Architecture rules (enforced on every edit and in CI)`);
    for (const r of rules) out.push(`- **${r.id}**${r.adr ? ` (${r.adr})` : ""}: ${r.description ?? ""} — ${describeRule(r)}`);
  }
  for (const r of redirected) out.push(`> ${r.from} is ${r.status}${r.to.length ? `; using ${r.to.join(", ")} instead` : " and has no successor"}.`);
  if (missing.length) out.push(`> Not found in the baseline: ${missing.join(", ")}. Treat as NEW (needs a change request), never as implied.`);
  let used = out.join("\n").length;
  // Items the caller named are always printed; the rest (found by path, search or reference) fill what is left.
  // The successor of a named item that was superseded stands in for it.
  const explicit = new Set([...ids, ...redirected.filter((r) => ids.includes(r.from)).flatMap((r) => r.to)]);
  const rank = (s) => (explicit.has(s.item.id) ? 0 : s.direct ? 1 : 2);
  const ordered = [...selected].sort((a, b) => rank(a) - rank(b) || a.item.id.localeCompare(b.item.id));
  const omitted = [];
  let exceeded = false;
  for (const s of ordered) {
    const { item, direct } = s;
    const block = `\n---\n<!-- ${item.id} · ${item.kind} · ${approval.label(item) ?? item.status} · ${item.file}:${item.line}${direct ? "" : " · related"} -->\n${item.text}\n`;
    if (used + block.length > maxChars) {
      if (rank(s) !== 0) {
        omitted.push(item.id);
        continue;
      }
      exceeded = true;
    }
    out.push(block);
    used += block.length;
  }
  if (exceeded) out.push(`\n> The explicitly requested items exceed the size limit (${maxChars} characters); they are printed in full.`);
  if (omitted.length) out.push(`\n> Omitted for size (${omitted.length}): ${omitted.join(", ")}. Request them explicitly by id.`);
  if (!selected.length && !comps.length) out.push(`\nNo matching baseline items. If the request introduces behavior, it is NEW scope: open a change request.`);
  return out.join("\n");
}

/** Deterministic part of the preflight: candidates, conflicts with open CRs, protections. */
export function renderPreflight(root, gov, index, { request, paths = [], ids = [] }) {
  const baseline = loadBaseline(root);
  const changes = listChanges(root, gov);
  const active = activeChange(root);
  const comps = componentsForPaths(index, paths);
  const hits = searchItems(index, request, { limit: 10 });
  const candidateIds = [...new Set([...ids, ...comps.flatMap((c) => c.refs ?? []), ...hits.map((h) => h.item.id)])];
  const open = changes.filter((c) => c.state !== "archived");
  const overlapping = open.filter((c) => [c.meta.affects ?? []].flat().some((id) => candidateIds.includes(id)));
  const touchesNormative = paths.filter((p) => isNormativePath(gov, p));
  const touchesHuman = paths.filter((p) => matchAny(p, gov.human_only_paths));

  const approval = approvalLabels(root, baseline);
  const lines = [];
  lines.push(`# Preflight`);
  const unapproved = approval.warning(candidateIds.map((id) => index.items.get(id)).filter(Boolean));
  if (unapproved) lines.push(unapproved);
  lines.push(`**Request:** ${request}`);
  lines.push(`**Baseline:** v${baseline.version} (${baseline.status})${active ? ` · **Active change:** ${active.id} ${active.title ?? ""}` : " · no active change"}`);
  if (baseline.status !== "accepted") lines.push(`\n> ⚠ The baseline is not accepted yet. Only the engineering-bootstrap flow may run; feature work must wait.`);
  lines.push(`\n## Candidate baseline items (deterministic match — confirm by reading them)`);
  if (!candidateIds.length) lines.push(`- none found: likely NEW scope`);
  for (const id of candidateIds) {
    const it = index.items.get(id);
    if (!it) lines.push(`- ${id} — not in baseline`);
    else lines.push(`- ${it.id} [${approval.label(it) ?? it.status}] ${it.title} — ${it.file}:${it.line}`);
  }
  if (comps.length) {
    lines.push(`\n## Components touched`);
    for (const c of comps) lines.push(`- ${c.id}: paths ${(c.paths ?? []).join(", ")}; contracts ${(c.contracts ?? []).join(", ") || "none"}`);
  }
  lines.push(`\n## Open change requests on the same items`);
  if (!overlapping.length) lines.push(`- none`);
  for (const c of overlapping) lines.push(`- ${c.id} [${c.meta.status}] ${c.meta.title} — affects ${[c.meta.affects ?? []].flat().join(", ")} → coordinate or wait`);
  if (touchesNormative.length || touchesHuman.length) {
    lines.push(`\n## Protected paths in scope`);
    for (const p of touchesNormative) lines.push(`- ${p}: normative → changes only inside a change request's design window (the user opens it)`);
    for (const p of touchesHuman) lines.push(`- ${p}: human-only`);
  }
  try {
    const a = assessDocumentation(root, gov);
    if (a.missing.length || a.grew) {
      lines.push(`\n## Documentation (level ${a.level}${a.grew ? `, grew from ${a.recorded}` : ""})`);
      lines.push(`- Missing for this level: ${a.missing.map((d) => d.title).join("; ") || "none"}. Mention it to the user if this work touches those areas; \`agd docs\` has the details.`);
    }
  } catch {
    // documentation assessment is advisory here
  }
  lines.push(`\n## Next steps (agent)`);
  lines.push(`1. Read the exact text: \`node .engineering/agd/agd.mjs context ${candidateIds.slice(0, 8).join(" ") || "--search \"<terms>\""}\``);
  lines.push(`2. Classify: question | patch (fits accepted baseline, ≤ ${gov.change_control.trivial_max_changed_lines} lines) | authorized (approved CR) | design needed | conflict.`);
  lines.push(`3. patch/authorized → implement with ODD, citing the IDs. design needed/conflict → create the change request (\`agd change new\` with the impact analysis), then ask the user to type \`!agd change design CR-XXXX\` and STOP: the design is edited inside that window and a human approves it.`);
  return lines.join("\n");
}
