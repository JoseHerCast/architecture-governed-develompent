// Token and cost usage per model, agent and role.
//
// The guard plugin appends one line per finished model step to .engineering/local/usage.jsonl
// (OpenCode's `session.step.ended` event: tokens and cost; the agent and model come from the
// `model.request` hook that preceded the step). `agd usage` and the OpenCode sidebar read it.
//
// Cost is what OpenCode reports for the model, from its models.dev price catalog. With a subscription
// (Claude Pro, ChatGPT Plus) it is not what you pay: it may be 0 or the equivalent API price.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { PATHS } from "./config.mjs";
import { parseSince } from "./routing.mjs";

export const USAGE_GROUPS = ["model", "agent", "role", "day", "session"];

/** One usage.jsonl line from a `session.step.ended` / `session.step.failed` event and the route seen for its session. */
export function usageEntry(data, route = {}, ts = new Date().toISOString()) {
  const t = data?.tokens ?? {};
  return {
    ts,
    event: "usage",
    session: data?.sessionID ?? null,
    message: data?.assistantMessageID ?? null,
    agent: route.agent ?? null,
    role: route.role ?? null,
    model: route.model ?? null,
    finish: data?.finish ?? null,
    input: t.input ?? 0,
    output: t.output ?? 0,
    reasoning: t.reasoning ?? 0,
    cache_read: t.cache?.read ?? 0,
    cache_write: t.cache?.write ?? 0,
    cost: Number(data?.cost ?? 0) || 0,
  };
}

export function readUsageLog(root, { since } = {}) {
  const file = path.join(root, PATHS.usageLog);
  if (!existsSync(file)) return [];
  const from = parseSince(since);
  const out = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e?.event === "usage" && (!from || Date.parse(e.ts) >= from)) out.push(e);
  }
  return out;
}

/** Tokens the model processed in a step, excluding cache reads and writes (shown apart). */
export function stepTokens(e) {
  return (e.input ?? 0) + (e.output ?? 0) + (e.reasoning ?? 0);
}

function keyOf(e, by) {
  if (by === "day") return String(e.ts ?? "").slice(0, 10) || "?";
  return e[by] ?? (by === "role" ? "(sin rol)" : "?");
}

export function summarizeUsage(entries, { by = "model" } = {}) {
  if (!USAGE_GROUPS.includes(by)) throw new Error(`--by must be one of: ${USAGE_GROUPS.join(", ")}`);
  const empty = (key) => ({ key, steps: 0, input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0, tokens: 0, cost: 0 });
  const rows = new Map();
  const total = empty("total");
  for (const e of entries) {
    const key = keyOf(e, by);
    const r = rows.get(key) ?? empty(key);
    for (const s of [r, total]) {
      s.steps++;
      for (const f of ["input", "output", "reasoning", "cache_read", "cache_write"]) s[f] += e[f] ?? 0;
      s.tokens += stepTokens(e);
      s.cost += e.cost ?? 0;
    }
    rows.set(key, r);
  }
  const sorted = [...rows.values()].sort(by === "day" ? (a, b) => a.key.localeCompare(b.key) : (a, b) => b.tokens - a.tokens || b.cost - a.cost);
  return { by, rows: sorted, total };
}

export function formatTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(v >= 1e4 ? 0 : 1)}k`;
  return String(v);
}

export function formatCost(n) {
  const v = Number(n) || 0;
  return v > 0 && v < 0.01 ? "<$0.01" : `$${v.toFixed(2)}`;
}

export function renderUsage(summary, { since } = {}) {
  const lines = [];
  const t = summary.total;
  lines.push(`Usage by ${summary.by}${since ? ` (last ${since})` : ""} — ${t.steps} model step(s) · ${formatTokens(t.tokens)} tokens · ${formatCost(t.cost)}`);
  lines.push("");
  lines.push(`| ${summary.by[0].toUpperCase()}${summary.by.slice(1)} | Steps | Input | Output | Reasoning | Cache read | Cache write | Cost |`);
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const r of [...summary.rows, t]) {
    const name = r === t ? "**Total**" : r.key;
    lines.push(`| ${name} | ${r.steps} | ${formatTokens(r.input)} | ${formatTokens(r.output)} | ${formatTokens(r.reasoning)} | ${formatTokens(r.cache_read)} | ${formatTokens(r.cache_write)} | ${formatCost(r.cost)} |`);
  }
  lines.push("");
  lines.push("Tokens and cost as OpenCode reports them per step. With a subscription (Claude Pro, ChatGPT Plus) the cost is the");
  lines.push("catalog price, not what you pay; your plan's remaining quota is not exposed by OpenCode.");
  return lines.join("\n");
}
