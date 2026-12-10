// Visibility over model routing: what the guard observed, and whether the policy is satisfiable.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { PATHS, loadModels } from "./config.mjs";
import { formatModelRef, parseModelRef } from "./policy.mjs";
import { agentRole } from "./profiles.mjs";
import { execPortable } from "./util.mjs";

/**
 * Lines of `agd models show`: agent, the role in force, the model OpenCode resolved, and the design-window
 * role when the policy has one. `agents` is the output of `opencode debug agents`.
 */
export function effectiveModelRows(models, agents, { designWindow = null, all = false } = {}) {
  const rows = [];
  for (const a of agents) {
    const { role, usual, design } = agentRole(models, a.id, { designWindow });
    if (!role && !all) continue;
    const mapped = usual ? models.design_window_role?.[a.id] : null;
    const note = design ? `  (design window ${designWindow.cr} open; usually ${usual})` : mapped ? `  (design window: ${mapped})` : "";
    rows.push(`  ${a.id.padEnd(22)} ${(role ?? "-").padEnd(20)} ${a.model ? formatModelRef(a.model) : "(session model)"}${note}`);
  }
  return rows;
}

export function parseSince(value) {
  if (!value) return 0;
  const m = /^(\d+)([hdw])$/.exec(value);
  if (!m) {
    const t = Date.parse(value);
    return Number.isNaN(t) ? 0 : t;
  }
  const ms = { h: 3600e3, d: 86400e3, w: 7 * 86400e3 }[m[2]];
  return Date.now() - Number(m[1]) * ms;
}

export function readRoutingLog(root, { since } = {}) {
  const file = path.join(root, PATHS.routingLog);
  if (!existsSync(file)) return [];
  const from = parseSince(since);
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter((e) => e && (!from || Date.parse(e.ts) >= from));
}

export function summarize(events) {
  const byAgent = new Map();
  for (const e of events) {
    if (e.event !== "model.request") continue;
    const key = e.agent ?? "?";
    const s = byAgent.get(key) ?? { agent: key, role: e.role ?? null, calls: 0, compliant: 0, violation: 0, unmapped: 0, auxiliary: 0, blocked: 0, models: {} };
    s.calls++;
    s[e.status] = (s[e.status] ?? 0) + 1;
    if (e.blocked) s.blocked++;
    s.models[e.model] = (s.models[e.model] ?? 0) + 1;
    if (e.role) s.role = e.role;
    byAgent.set(key, s);
  }
  const corrections = events.filter((e) => e.event === "subagent.corrected");
  const governed = [...byAgent.values()].filter((s) => s.role);
  const total = governed.reduce((n, s) => n + s.calls, 0);
  const ok = governed.reduce((n, s) => n + s.compliant, 0);
  return {
    fallbacks: events.filter((e) => e.event === "fallback"),
    escalations: events.filter((e) => e.event === "escalation" || e.event === "escalation.exhausted"),
    agents: [...byAgent.values()].sort((a, b) => b.calls - a.calls),
    corrections,
    violations: events.filter((e) => e.event === "model.request" && e.status === "violation"),
    compliance: total ? ok / total : null,
    total: events.filter((e) => e.event === "model.request").length,
  };
}

export function renderSummary(summary) {
  const lines = [];
  const pct = summary.compliance === null ? "n/a" : `${(summary.compliance * 100).toFixed(1)}%`;
  lines.push(`Model routing — ${summary.total} model call(s) observed · compliance of governed agents: ${pct} · subagent corrections: ${summary.corrections.length}`);
  lines.push("");
  lines.push(`| Agent | Role | Calls | OK | Violations | Blocked | Models used |`);
  lines.push(`|---|---|---:|---:|---:|---:|---|`);
  for (const s of summary.agents) {
    const used = Object.entries(s.models)
      .sort((a, b) => b[1] - a[1])
      .map(([m, n]) => `${m} ×${n}`)
      .join(", ");
    lines.push(`| ${s.agent} | ${s.role ?? (s.auxiliary ? "auxiliary" : "unmapped")} | ${s.calls} | ${s.compliant} | ${s.violation} | ${s.blocked} | ${used} |`);
  }
  if (summary.violations.length) {
    lines.push("");
    lines.push(`Last violations:`);
    for (const v of summary.violations.slice(-10)) lines.push(`- ${v.ts} ${v.agent}: got ${v.model}, expected ${v.expected.join(" | ")}${v.blocked ? " (blocked)" : ""}`);
  }
  const moves = [...(summary.fallbacks ?? []).map((e) => ({ ...e, why: `quota: ${e.reason ?? "?"}` })), ...(summary.escalations ?? []).map((e) => ({ ...e, why: `no progress: ${e.failures} failing ${e.kind} runs${e.observed_only ? " (observe: not moved)" : ""}` }))].sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  if (moves.length) {
    lines.push("");
    lines.push(`Model changes in sessions (fallback on quota, escalation on lack of progress): ${moves.length}`);
    for (const e of moves.slice(-10)) lines.push(`- ${e.ts} ${e.agent ?? "?"}: ${e.from ?? "?"} → ${e.to ?? "nothing left (agent told to stop and report)"} — ${e.why}`);
  }
  lines.push("");
  lines.push(`Evidence level: "selected" — the model OpenCode dispatched the request to. Provider-reported model identity is not captured.`);
  return lines.join("\n");
}

export function availableModels(root = process.cwd(), opencodeBin = "opencode") {
  // AGD_GUARD_QUIET: listing models is a read, so the project's guard plugin must not append to its audit log.
  const out = execPortable(opencodeBin, ["models", "--standalone"], { cwd: root, env: { ...process.env, PWD: root, AGD_GUARD_QUIET: "1" },timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
  return new Set(out.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[\w.-]+\/\S+$/.test(l)));
}

/** Compare every referenced model against what the local OpenCode can actually reach. */
export function checkModels(root, available) {
  const models = loadModels(root);
  const rows = [];
  for (const [role, def] of Object.entries(models.roles ?? {})) {
    for (const ref of def.models ?? []) {
      const parsed = parseModelRef(ref);
      const key = parsed ? `${parsed.providerID}/${parsed.id}` : ref;
      rows.push({ role, ref, available: available.has(key), preferred: def.models[0] === ref });
    }
  }
  const roles = Object.keys(models.roles ?? {}).map((role) => ({
    role,
    agents: Object.entries(models.agents ?? {}).filter(([, r]) => r === role).map(([a]) => a),
    satisfiable: rows.some((r) => r.role === role && r.available),
    preferredAvailable: rows.some((r) => r.role === role && r.preferred && r.available),
  }));
  return { mode: models.mode, rows, roles };
}
