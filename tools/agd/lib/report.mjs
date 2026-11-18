// agd metrics: the pilot's numbers in decision units, from repository data only — archived change requests and
// their metrics.json, .engineering/ci-results.json, the baseline history, trust per component and the gardener's
// repository signals. Local logs (.engineering/local/) are never read, so every clone and CI print the same report
// for the same commit and the same "now". Read-only.
//
// A decision is printed only when the data supports it; otherwise the report says how much data is missing.
// The decisions that need the human (`pending`) are also the block the guard shows the agd agent at session start
// (`agd metrics --pending`): nothing when nothing needs deciding.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { currentMeasures, readBaselineMetrics } from "./baseline-metrics.mjs";
import { PATHS } from "./config.mjs";
import { listChanges } from "./changes.mjs";
import { loadCiResults } from "./ci.mjs";
import { SIGNALS, gardenReport } from "./garden.mjs";
import { METRICS_FILE } from "./metrics.mjs";
import { parseSince } from "./routing.mjs";
import { UNMAPPED, cleanReasons, formatTrust, trustReport, trustSettings } from "./trust.mjs";
import { AgdError } from "./util.mjs";

export const DEFAULT_SINCE = "30d";
/** A trend becomes a decision when the median moved at least this much (25%) between two periods. */
export const TREND_CHANGE = 0.25;
/** ...and by at least this much in absolute terms, so a few hours or a few cents never make a headline. */
export const TREND_MIN_DAYS = 1;
export const TREND_MIN_USD = 0.1;
const DAY = 86400e3;
const TYPES = ["feature", "structural", "patch"];
const TOKEN_FIELDS = ["input", "output", "reasoning"];

/** The agent whose sessions start with the pending decisions (the guard adds them to its system prompt). */
export const SESSION_DECISIONS_AGENT = "agd";
/** Lines of the pending-decisions block, header included. */
export const PENDING_MAX_LINES = 5;
/** The guard's cache key: the block is recomputed when HEAD moves or the day changes (periods are counted in days). */
export const sessionDecisionsKey = (head, date = new Date()) => `${head || "none"}@${date.toISOString().slice(0, 10)}`;

/** What the report cannot see. Printed with the sources, so nobody reads a missing number as zero. */
export const NOT_MEASURED = [
  "cost and tokens of a change request closed on a machine without the guard's logs (null in its metrics.json)",
  "sessions on machines other than the one that closed the change request (metrics.json counts the closing machine only)",
  "guard denials, restored files and routing mistakes outside metrics.json (they live in each machine's .engineering/local/)",
  "time a person spent outside the tools (reading, meetings); waiting time is measured between recorded dates only",
];

const round = (n, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;
const flat = (v) => [v ?? []].flat().filter(Boolean).map(String);
const sortedObject = (map) => Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function median(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return round(v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2, 4);
}
const sum = (values) => round(values.reduce((n, x) => n + x, 0), 4);

function daysBetween(from, to) {
  const a = Date.parse(from ?? "");
  const b = Date.parse(to ?? "");
  return Number.isFinite(a) && Number.isFinite(b) ? (b - a) / DAY : null;
}

/** --since: a duration counted back from `now` (30d, 2w, 12h) or a date. Throws on anything else. */
export function periodStart(since, now) {
  const value = String(since ?? DEFAULT_SINCE);
  const m = /^(\d+)([hdw])$/.exec(value);
  const from = m ? now - Number(m[1]) * { h: 3600e3, d: DAY, w: 7 * DAY }[m[2]] : parseSince(value);
  if (!from || from >= now) throw new AgdError(`Invalid --since "${value}": use a duration (30d, 2w, 12h) or a past date (2026-10-01)`);
  return from;
}

/** metrics.json of an archived change request, or null (closed before agd wrote it, or unreadable). */
function readMetrics(cr) {
  const file = path.join(cr.dir, METRICS_FILE);
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

const typeOf = (cr) => (TYPES.includes(cr.meta.type) ? cr.meta.type : "feature");
const presentTypes = (crs) => TYPES.filter((t) => crs.some((c) => typeOf(c) === t));

function delivery(crs) {
  const count = (key) => {
    const m = new Map();
    for (const c of crs) m.set(key(c), (m.get(key(c)) ?? 0) + 1);
    return sortedObject(m);
  };
  const implemented = crs.filter((c) => c.meta.status === "implemented");
  const days = {};
  for (const type of presentTypes(implemented)) {
    // created_at is the creation time; CRs created before it existed have only the date (created).
    const of = implemented.filter((c) => typeOf(c) === type).map((c) => ({ ...c.meta, created: c.meta.created_at ?? c.meta.created }));
    days[type] = {
      count: of.length,
      waiting_median: median(of.map((m) => daysBetween(m.created, m.approved_at))),
      building_median: median(of.map((m) => daysBetween(m.approved_at, m.closed_at))),
      total_median: median(of.map((m) => daysBetween(m.created, m.closed_at))),
      to_design_median: median(of.map((m) => daysBetween(m.created, m.design_opened_at))),
      design_median: median(of.map((m) => daysBetween(m.design_opened_at, m.approved_at))),
    };
  }
  const agent = crs.filter((c) => String(c.meta.closed_by ?? "").trim().toLowerCase() === "agent").length;
  return { closed: crs.length, by_status: count((c) => String(c.meta.status ?? "unknown")), by_type: count(typeOf), closed_by: { agent, human: crs.length - agent }, days };
}

function cost(implemented, metricsOf) {
  const out = {};
  for (const type of presentTypes(implemented)) {
    const of = implemented.filter((c) => typeOf(c) === type).map((c) => metricsOf.get(c.id));
    const costs = of.map((m) => m?.cost_usd).filter((x) => typeof x === "number" && Number.isFinite(x));
    const tokens = of.filter((m) => m?.tokens && typeof m.tokens === "object").map((m) => TOKEN_FIELDS.reduce((n, f) => n + (Number(m.tokens[f]) || 0), 0));
    out[type] = {
      crs: of.length,
      with_cost: costs.length,
      cost_median: median(costs),
      cost_total: costs.length ? sum(costs) : null,
      tokens_median: median(tokens),
      tokens_total: tokens.length ? sum(tokens) : null,
    };
  }
  return out;
}

function quality(crs, implemented, metricsOf, reasonsFor, runs) {
  let met = 0;
  let replayed = 0;
  for (const c of implemented) {
    const proved = new Set(flat(c.meta.criteria_replay).map((e) => /^\s*(AC-\d+)\s*=/i.exec(e)?.[1]?.toUpperCase()).filter(Boolean));
    for (const id of flat(c.meta.criteria_met)) {
      met++;
      if (proved.has(id.toUpperCase())) replayed++;
    }
  }
  const clean = implemented.filter((c) => !reasonsFor(c).length).length;
  const ids = new Set(implemented.map((c) => c.id));
  const own = runs.filter((r) => ids.has(r.cr));
  const withRuns = new Set(own.map((r) => r.cr)).size;
  const failed = own.filter((r) => r.conclusion === "failure").length;
  const mistakes = {};
  for (const s of SIGNALS) {
    const values = crs.map((c) => metricsOf.get(c.id)?.mistakes?.[s.key]).filter((x) => typeof x === "number" && Number.isFinite(x));
    if (values.length) mistakes[s.key] = { crs: values.length, total: sum(values), per_cr: round(sum(values) / values.length) };
  }
  return {
    replay: { met, replayed, share: met ? round(replayed / met, 4) : null },
    clean: { implemented: implemented.length, clean, share: implemented.length ? round(clean / implemented.length, 4) : null },
    ci: { crs_with_runs: withRuns, runs: own.length, failed, failed_per_cr: withRuns ? round(failed / withRuns) : null },
    mistakes,
  };
}

function periodStats(crs, ctx) {
  const implemented = crs.filter((c) => c.meta.status === "implemented");
  return {
    delivery: delivery(crs),
    cost: cost(implemented, ctx.metricsOf),
    cost_coverage: { crs: implemented.length, with_cost: implemented.filter((c) => Number.isFinite(ctx.metricsOf.get(c.id)?.cost_usd)).length },
    quality: quality(crs, implemented, ctx.metricsOf, ctx.reasonsFor, ctx.runs),
  };
}

const change = (previous, current) => ({ previous, current, change: previous === null || current === null || previous === 0 ? null : round((current - previous) / previous, 4) });

function trend(cur, prev) {
  const out = { closed: change(prev.delivery.closed, cur.delivery.closed), clean_share: change(prev.quality.clean.share, cur.quality.clean.share) };
  for (const type of TYPES) {
    const c = cur.delivery.days[type];
    const p = prev.delivery.days[type];
    if (!c && !p) continue;
    const pick = (o, key) => o?.[key] ?? null;
    out[type] = {
      implemented: change(pick(p, "count") ?? 0, pick(c, "count") ?? 0),
      waiting_median: change(pick(p, "waiting_median"), pick(c, "waiting_median")),
      building_median: change(pick(p, "building_median"), pick(c, "building_median")),
      total_median: change(pick(p, "total_median"), pick(c, "total_median")),
      cost_median: change(pick(prev.cost[type], "cost_median"), pick(cur.cost[type], "cost_median")),
    };
  }
  return out;
}

const pct = (share) => `${Math.round(share * 100)}%`;
const d1 = (n) => (n === null || n === undefined ? "n/a" : n.toFixed(1));
const usd = (n) => (n === null || n === undefined ? "n/a" : `$${n.toFixed(2)}`);
const int = (n) => (n === null || n === undefined ? "n/a" : Math.round(n).toLocaleString("en-US"));

/**
 * The decision lines, in a fixed order: data, delivery and cost, quality, trust, rules, gardener. `pending: true`
 * marks the ones that wait for the human: waiting longer than building, replay gaps, a component restricted or that
 * reached parallel during the period (`levelsBefore`: level per component at the start of the period), rules with
 * no effect or a worse one, and the gardener's findings. Trends, "not enough data" and stable levels are information.
 */
function decisions({ cur, prev, settings, trust, levelsBefore, rules, findings }) {
  const out = [];
  const add = (kind, subject, text, pending = false) => out.push({ kind, subject, text, ...(pending ? { pending: true } : {}) });
  const min = settings.min_crs;
  const implemented = cur.quality.clean.implemented;
  if (implemented < min) {
    add("data", "period", `not enough data yet (${plural(implemented, "implemented change request")} closed in the period, need ${min}): no delivery, cost or quality decision`);
  } else {
    for (const type of TYPES) {
      const c = cur.delivery.days[type];
      const p = prev.delivery.days[type];
      if (c && p && c.count >= min && p.count >= min) {
        const t = change(p.total_median, c.total_median);
        if (t.change !== null && Math.abs(t.change) >= TREND_CHANGE && Math.abs(t.current - t.previous) >= TREND_MIN_DAYS) add("trend", type, `days per ${type} ${t.change > 0 ? "rose" : "fell"} ${pct(Math.abs(t.change))} vs the previous period (median ${d1(p.total_median)} → ${d1(c.total_median)})`);
      }
      const cc = cur.cost[type];
      const pc = prev.cost[type];
      if (cc && pc && cc.with_cost >= min && pc.with_cost >= min) {
        const t = change(pc.cost_median, cc.cost_median);
        if (t.change !== null && Math.abs(t.change) >= TREND_CHANGE && Math.abs(t.current - t.previous) >= TREND_MIN_USD) add("trend", type, `cost per ${type} ${t.change > 0 ? "rose" : "fell"} ${pct(Math.abs(t.change))} vs the previous period (median ${usd(pc.cost_median)} → ${usd(cc.cost_median)})`);
      }
      if (c && c.count >= min && c.waiting_median !== null && c.building_median !== null && c.waiting_median >= 1 && c.waiting_median > c.building_median) {
        add("delivery", type, `${type} change requests wait for the human longer than they take to build (median ${d1(c.waiting_median)} vs ${d1(c.building_median)} days): approve sooner`, true);
      }
    }
    const r = cur.quality.replay;
    if (r.met && r.replayed < r.met) {
      add("quality", "replay", `${r.met - r.replayed} of ${r.met} met criteria ${r.met - r.replayed === 1 ? "has" : "have"} no replay (${pct(1 - r.share)}): the agent cannot close those change requests itself and CI cannot replay them; add --replay`, true);
    }
  }
  const unknown = [];
  for (const row of trust.components) {
    if (row.component === UNMAPPED) continue;
    const t = formatTrust(row.trust);
    const counted = `${row.clean} of ${row.total} change requests clean`;
    if (row.trust === null) unknown.push(row.component);
    else if (row.restricted_by_governance) {
      if (row.level !== "restricted") add("trust", row.component, `${row.component}: trust ${t} while in restricted_components (${counted}): consider removing it from restricted_components`, true);
    } else if (row.level === "parallel") add("trust", row.component, `${row.component}: may run in parallel (trust ${t}): ${counted}`, levelsBefore.get(row.component) !== "parallel");
    else if (row.trust >= settings.parallel_min && !trust.lever) add("trust", row.component, `${row.component}: trust ${t} but no verification lever: set verification.control_cli or ci.verification_command to let it run in parallel`);
    else if (row.level === "solo") add("trust", row.component, `${row.component}: one subagent at a time (trust ${t}, parallel needs ${settings.parallel_min.toFixed(2)}): ${counted}`);
    else add("trust", row.component, `${row.component}: restricted (trust ${t}): ${counted}; narrow it (agd garden), and as a last resort consider restricted_components`, true);
  }
  if (unknown.length) add("trust", "unknown", `trust unknown for ${unknown.join(", ")}: fewer than ${min} implemented change requests each, so they stay solo`);
  for (const r of rules) {
    const scores = `score ${r.before.score} → ${r.after.score} in ${r.components.join(", ")}`;
    if (r.verdict === "no change") add("rule", r.rule, `${r.rule}: no change after ${r.window_days} days (${scores}): consider removing it`, true);
    else if (r.verdict === "worse") add("rule", r.rule, `${r.rule}: more mistakes after it in ${r.window_days} days (${scores}): review it or remove it`, true);
    else if (r.verdict === "effective") add("rule", r.rule, `${r.rule}: effective after ${r.window_days} days (${scores}): keep it`);
  }
  for (const f of findings) add("garden", f.component, `${f.component}: recurring mistakes (garden score ${f.score}): suggested correction: ${f.rung} (agd garden --component ${f.component})`, true);
  return out;
}

/**
 * The report. options: { since: "30d" | "2026-10-01" (default 30d), now: epoch ms }. The previous period is the same
 * length, just before. Returns { period, previous, settings, decisions, current, previous_stats, trend, sources, not_measured }.
 */
export function metricsReport(root, gov, { since = DEFAULT_SINCE, now = Date.now() } = {}) {
  const from = periodStart(since, now);
  const prevFrom = from - (now - from);
  const archived = listChanges(root, gov).filter((c) => c.state === "archived");
  const closedAt = (c) => Date.parse(c.meta.closed_at ?? "");
  const inRange = (a, b) => archived.filter((c) => closedAt(c) >= a && closedAt(c) < b).sort((x, y) => (x.id < y.id ? -1 : 1));
  const current = archived.filter((c) => closedAt(c) >= from && closedAt(c) <= now).sort((x, y) => (x.id < y.id ? -1 : 1));
  const previous = inRange(prevFrom, from);
  const metricsOf = new Map([...current, ...previous].map((c) => [c.id, readMetrics(c)]));
  let runs = [];
  let ciSource;
  try {
    runs = loadCiResults(root).runs;
    ciSource = existsSync(path.join(root, PATHS.ciResults)) ? `${PATHS.ciResults} (${runs.length} runs)` : `${PATHS.ciResults} (absent: close imports runs with gh, or agd ci import)`;
  } catch {
    ciSource = `${PATHS.ciResults} (unreadable)`;
  }
  const ctx = { metricsOf, reasonsFor: cleanReasons(root, gov), runs };
  const cur = periodStats(current, ctx);
  const prev = periodStats(previous, ctx);
  const settings = trustSettings(gov);
  const trust = trustReport(root, gov, { now });
  const levelsBefore = new Map(trustReport(root, gov, { now: from }).components.map((row) => [row.component, row.level]));
  // Rules: every rule an acceptance added (not only those of the period); findings: the period's repository signals.
  const rules = gardenReport(root, gov, { now, local: false }).rules.items;
  const garden = gardenReport(root, gov, { since: new Date(from).toISOString(), now, local: false });
  const withMetrics = current.filter((c) => metricsOf.get(c.id)).length;
  const baseline = readBaselineMetrics(root);
  return {
    period: { since: String(since), from: new Date(from).toISOString(), to: new Date(now).toISOString(), days: round((now - from) / DAY, 1) },
    previous: { from: new Date(prevFrom).toISOString(), to: new Date(from).toISOString() },
    settings: { min_crs: settings.min_crs, trend_change: TREND_CHANGE, trend_min_days: TREND_MIN_DAYS, trend_min_usd: TREND_MIN_USD, parallel_min: settings.parallel_min, solo_min: settings.solo_min, garden_min_score: garden.threshold },
    decisions: decisions({ cur, prev, settings, trust, levelsBefore, rules, findings: garden.findings }),
    current: cur,
    previous_stats: prev,
    trend: trend(cur, prev),
    before_agd: baseline ? { baseline, current: currentMeasures(root, from, now) } : null,
    sources: [
      `${gov.changes_dir ?? "changes"}/archived/ (${plural(current.length, "change request")} closed in the period, ${previous.length} in the previous one)`,
      `${METRICS_FILE} in ${withMetrics} of the ${current.length} closed in the period`,
      ciSource,
      baseline
        ? `${PATHS.baselineMetrics} (Git history, ${baseline.window_days} days before ${baseline.to ? baseline.to.slice(0, 10) : "agd"}: ${plural(baseline.commits ?? 0, "commit")})`
        : `${PATHS.baselineMetrics} (absent: agd init and agd upgrade record it; or run agd metrics --baseline)`,
      ...garden.sources.repository.filter((s) => !s.startsWith(PATHS.ciResults) && !s.startsWith(`${gov.changes_dir ?? "changes"}/archived/`)),
    ],
    not_measured: NOT_MEASURED,
  };
}

// ---------------------------------------------------------------------------
// Rendering: the same content as text (terminal) and Markdown (GitHub job summary).
// ---------------------------------------------------------------------------

const day = (iso) => iso.slice(0, 10);
const typesOf = (r) => TYPES.filter((t) => r.current.delivery.days[t] || r.current.cost[t]);

function deliveryLines(r) {
  const d = r.current.delivery;
  const list = (o) => Object.entries(o).map(([k, n]) => `${k} ${n}`).join(", ") || "none";
  const lines = [`Closed: ${d.closed} (${list(d.by_status)}); by type: ${list(d.by_type)}; closed by the agent: ${d.closed_by.agent} of ${d.closed}${d.closed ? ` (${pct(d.closed_by.agent / d.closed)})` : ""}`];
  return { lines, rows: TYPES.filter((t) => d.days[t]).map((t) => ({ type: t, ...d.days[t] })) };
}

function costLine(type, c) {
  if (!c.with_cost) return `${type}: no cost data (0 of ${plural(c.crs, "change request")}: closed on a machine without the guard's logs, or before agd recorded them)`;
  return `${type}: cost known for ${c.with_cost} of ${c.crs}; median ${usd(c.cost_median)}, total ${usd(c.cost_total)}; tokens (input + output + reasoning) median ${int(c.tokens_median)}, total ${int(c.tokens_total)}`;
}

function qualityLines(q) {
  const lines = [];
  lines.push(q.replay.met ? `Met criteria proved by a replay: ${q.replay.replayed} of ${q.replay.met} (${pct(q.replay.share)})` : "Met criteria proved by a replay: no met criteria in the period");
  lines.push(q.clean.implemented ? `Clean on the first try (as trust counts it): ${q.clean.clean} of ${q.clean.implemented} (${pct(q.clean.share)})` : "Clean on the first try: no implemented change request in the period");
  lines.push(q.ci.crs_with_runs ? `CI: ${q.ci.failed} failed of ${q.ci.runs} runs in ${plural(q.ci.crs_with_runs, "change request")} (${q.ci.failed_per_cr.toFixed(2)} failed runs per change request with runs)` : "CI: no runs imported for these change requests");
  const m = Object.entries(q.mistakes).filter(([, v]) => v.total > 0);
  lines.push(m.length ? `Mistakes per change request (metrics.json): ${m.map(([k, v]) => `${k} ${v.per_cr.toFixed(2)} (${plural(v.crs, "CR")})`).join(", ")}` : "Mistakes per change request (metrics.json): none recorded");
  return lines;
}

function trendLines(r) {
  const fmt = (t, f) => `${f(t.previous)} → ${f(t.current)}${t.change === null ? "" : ` (${t.change >= 0 ? "+" : ""}${Math.round(t.change * 100)}%)`}`;
  const lines = [`closed change requests: ${fmt(r.trend.closed, (n) => String(n ?? "n/a"))}`];
  if (r.trend.clean_share.previous !== null || r.trend.clean_share.current !== null) lines.push(`clean on the first try: ${fmt(r.trend.clean_share, (n) => (n === null ? "n/a" : pct(n)))}`);
  for (const type of TYPES) {
    const t = r.trend[type];
    if (!t) continue;
    lines.push(`${type}: implemented ${fmt(t.implemented, String)}; median days ${fmt(t.total_median, d1)}; median cost ${fmt(t.cost_median, usd)}`);
  }
  return lines;
}

/** The decisions that wait for the human (a subset of r.decisions, same order). */
export const pendingDecisions = (r) => r.decisions.filter((d) => d.pending);

/**
 * The session-start block: [] when nothing waits for the human; otherwise a header and one line per decision, at
 * most PENDING_MAX_LINES lines in all (the rest summarised as "... and N more").
 */
export function renderPending(r) {
  const items = pendingDecisions(r).map((d) => `- ${d.text}`);
  if (!items.length) return [];
  const room = PENDING_MAX_LINES - 1;
  const shown = items.length <= room ? items : [...items.slice(0, room - 1), `- … and ${items.length - room + 1} more: run agd metrics`];
  return ["agd: pending decisions for the human (agd metrics; tell the human one line each, never act on them alone):", ...shown];
}

/** The "before agd" comparison rows: [label, before, this period], formatted. */
function beforeAgdRows(r) {
  const b = r.before_agd.baseline;
  const c = r.before_agd.current ?? {};
  const share = (n) => (typeof n === "number" ? pct(n) : "n/a");
  const num = (n) => (typeof n === "number" ? String(n) : "n/a");
  const perWeek = (n) => (typeof n === "number" ? n.toFixed(2) : "n/a");
  return [
    ["commits per week", perWeek(b.commits_per_week), perWeek(c.commits_per_week)],
    ["revert commits", share(b.revert_share), share(c.revert_share)],
    ["fix commits", share(b.fix_share), share(c.fix_share)],
    ["files changed per commit (median)", num(b.files_changed_median), num(c.files_changed_median)],
  ];
}

function beforeAgdTitle(r) {
  const b = r.before_agd.baseline;
  if (!b.to) return "no Git history before agd";
  const now = r.before_agd.current?.clipped_to_adoption
    ? `commits on HEAD since agd was adopted (${day(r.before_agd.current.from)}; the period starts earlier)`
    : "commits of this period on HEAD";
  return `Git history, ${b.window_days} days before ${day(b.to)} (${plural(b.commits ?? 0, "commit")}) → ${now}; merges excluded`;
}

const decisionTexts = (r) => (r.decisions.length ? r.decisions.map((d) => d.text) : ["no decision needed: nothing crossed a threshold"]);

/** Plain text, the decisions first. */
export function renderMetrics(r) {
  const out = [`agd metrics: ${day(r.period.from)} → ${day(r.period.to)} (${r.period.days} days; previous period ${day(r.previous.from)} → ${day(r.previous.to)})`, ""];
  out.push("Decisions", ...decisionTexts(r).map((t) => `  - ${t}`), "");
  const d = deliveryLines(r);
  out.push("Delivery", ...d.lines.map((l) => `  ${l}`));
  for (const row of d.rows) {
    const design = row.to_design_median === null ? "" : ` (to open the design window ${d1(row.to_design_median)}, inside it ${d1(row.design_median)})`;
    out.push(`  ${row.type}: ${row.count} implemented; median days waiting for the human ${d1(row.waiting_median)}${design}, building ${d1(row.building_median)}, total ${d1(row.total_median)}`);
  }
  out.push("", "Cost", `  cost known for ${r.current.cost_coverage.with_cost} of ${plural(r.current.cost_coverage.crs, "implemented change request")}`);
  for (const t of TYPES) if (r.current.cost[t]) out.push(`  ${costLine(t, r.current.cost[t])}`);
  out.push("", "Quality", ...qualityLines(r.current.quality).map((l) => `  ${l}`));
  out.push("", "Trend (previous period → this one)", ...trendLines(r).map((l) => `  ${l}`));
  if (r.before_agd) out.push("", `Before agd (${beforeAgdTitle(r)})`, ...beforeAgdRows(r).map(([label, before, now]) => `  ${label}: ${before} → ${now}`));
  out.push("", "Sources (repository data only; the same on every clone)", ...r.sources.map((s) => `  ${s}`), "  Not measured:", ...r.not_measured.map((s) => `    - ${s}`));
  return out.join("\n");
}

const cell = (v) => String(v).replace(/\|/g, "\\|");
const table = (head, rows) => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`)];

/** Markdown for a GitHub job summary: the same content, with headings and short tables. */
export function renderMetricsMarkdown(r) {
  const out = [`## agd metrics: ${day(r.period.from)} → ${day(r.period.to)}`, "", `${r.period.days} days; previous period ${day(r.previous.from)} → ${day(r.previous.to)}. Repository data only.`, ""];
  out.push("### Decisions", "", ...decisionTexts(r).map((t) => `- ${t}`), "");
  const d = deliveryLines(r);
  out.push("### Delivery", "", ...d.lines, "");
  if (d.rows.length) {
    out.push(...table(["Type", "Implemented", "Waiting for the human (median days)", "Building (median days)", "Total (median days)"], d.rows.map((row) => [row.type, row.count, d1(row.waiting_median), d1(row.building_median), d1(row.total_median)])), "");
  }
  out.push("### Cost", "", `Cost known for ${r.current.cost_coverage.with_cost} of ${plural(r.current.cost_coverage.crs, "implemented change request")}.`, "");
  const costRows = typesOf(r).filter((t) => r.current.cost[t]);
  if (costRows.length) {
    out.push(...table(["Type", "With cost", "Median cost", "Total cost", "Median tokens"], costRows.map((t) => {
      const c = r.current.cost[t];
      return [t, `${c.with_cost} of ${c.crs}`, usd(c.cost_median), usd(c.cost_total), int(c.tokens_median)];
    })), "");
  }
  out.push("### Quality", "", ...qualityLines(r.current.quality).map((l) => `- ${l}`), "");
  out.push("### Trend", "", ...trendLines(r).map((l) => `- ${l}`), "");
  if (r.before_agd) out.push("### Before agd", "", `${beforeAgdTitle(r)}.`, "", ...table(["Measure", "Before agd", "This period"], beforeAgdRows(r)), "");
  out.push("### Sources", "", ...r.sources.map((s) => `- ${s}`), "", "Not measured:", "", ...r.not_measured.map((s) => `- ${s}`));
  return out.join("\n");
}
