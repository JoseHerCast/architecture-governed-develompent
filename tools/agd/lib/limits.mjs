// Subscription usage limits (5-hour and weekly windows) per provider, read passively from the responses
// OpenCode already receives. No credentials are read and no extra requests are made.
//
// Sources (not officially documented by the providers; formats can change, hence the discovery log):
// - Claude (Pro/Max OAuth): anthropic-ratelimit-unified-{5h,7d}-{utilization (0..1), reset (epoch s)}
// - ChatGPT (Codex OAuth): x-codex-{primary,secondary}-{used-percent (0..100), window-minutes,
//   reset-after-seconds | reset-at}; over WebSocket, a `rate_limits` object with the same fields.
// - Anything else that looks like a limit header is kept in `discovered` (name → last value, no
//   authorization or cookie headers), so formats such as OpenCode Go's can be confirmed and added.
//
// The snapshot is account-wide, so it lives in a per-user file shared by every project.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export function stateDir(env = process.env, platform = process.platform) {
  if (env.AGD_STATE_DIR) return env.AGD_STATE_DIR;
  if (platform === "win32") return path.join(env.LOCALAPPDATA || path.join(env.USERPROFILE || os.homedir(), "AppData", "Local"), "agd");
  return path.join(env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local", "state"), "agd");
}

export function limitsFile(env, platform) {
  return path.join(stateDir(env, platform), "limits.json");
}

export const PROVIDER_LABELS = { anthropic: "Claude", openai: "ChatGPT", "opencode-go": "OpenCode Go", opencode: "OpenCode Go" };

const SECRET = /authorization|cookie|token|key|secret|session/i;
const LIMIT_LIKE = /rate-?limit|ratelimit|quota|usage|allowance|limit|codex-(primary|secondary)/i;

function num(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Reset as ISO: epoch seconds/ms, ISO text, or seconds from now. */
function resetAt(value, now, { relative = false } = {}) {
  if (value === undefined || value === null || value === "") return null;
  const n = num(value);
  if (n === null) {
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : new Date(t).toISOString();
  }
  if (relative || n < 1e9) return new Date(now + n * 1000).toISOString();
  return new Date(n > 1e12 ? n : n * 1000).toISOString();
}

function windowKind(minutes) {
  if (minutes === null) return null;
  if (minutes <= 12 * 60) return "five_hour";
  if (minutes >= 6 * 24 * 60 && minutes <= 8 * 24 * 60) return "weekly";
  return null;
}

/** Normalize a header bag (Headers, Map or object) to a lowercase plain object. */
export function headerObject(headers) {
  const out = {};
  if (!headers) return out;
  const entries = typeof headers.entries === "function" ? headers.entries() : Object.entries(headers);
  for (const [k, v] of entries) out[String(k).toLowerCase()] = String(v);
  return out;
}

/**
 * Parse the limit windows a response carries. Returns { windows: { five_hour?, weekly? }, discovered }.
 * Each window: { used (0..1), resets_at (ISO|null), window_minutes|null }.
 */
export function parseLimitHeaders(headers, now = Date.now()) {
  const h = headerObject(headers);
  const windows = {};
  for (const [key, kind] of [["5h", "five_hour"], ["7d", "weekly"]]) {
    const used = num(h[`anthropic-ratelimit-unified-${key}-utilization`]);
    if (used !== null) windows[kind] = { used: used > 1 ? used / 100 : used, resets_at: resetAt(h[`anthropic-ratelimit-unified-${key}-reset`], now), window_minutes: key === "5h" ? 300 : 10080 };
  }
  for (const slot of ["primary", "secondary"]) {
    const used = num(h[`x-codex-${slot}-used-percent`]);
    if (used === null) continue;
    const minutes = num(h[`x-codex-${slot}-window-minutes`]);
    const kind = windowKind(minutes) ?? (slot === "primary" ? "five_hour" : "weekly");
    const reset = h[`x-codex-${slot}-reset-after-seconds`] !== undefined ? resetAt(h[`x-codex-${slot}-reset-after-seconds`], now, { relative: true }) : resetAt(h[`x-codex-${slot}-reset-at`], now);
    windows[kind] = { used: used / 100, resets_at: reset, window_minutes: minutes };
  }
  const discovered = {};
  for (const [k, v] of Object.entries(h)) if (LIMIT_LIKE.test(k) && !SECRET.test(k.replace(/ratelimit|rate-limit/g, ""))) discovered[k] = v.slice(0, 120);
  return { windows, discovered };
}

/** Parse a streamed frame/event that carries `rate_limits` (Codex over WebSocket or SSE). */
export function parseRateLimitFrame(frame, now = Date.now()) {
  if (typeof frame !== "string" || !frame.includes("rate_limits")) return null;
  let obj;
  try {
    obj = JSON.parse(frame.replace(/^data:\s*/, ""));
  } catch {
    return null;
  }
  const find = (o, depth = 0) => (o && typeof o === "object" && depth < 5 ? o.rate_limits ?? Object.values(o).map((v) => find(v, depth + 1)).find(Boolean) : undefined);
  const rl = find(obj);
  if (!rl) return null;
  const windows = {};
  for (const [slot, fallback] of [["primary", "five_hour"], ["secondary", "weekly"]]) {
    const w = rl[slot];
    const used = num(w?.used_percent);
    if (used === null) continue;
    const minutes = num(w.window_minutes);
    const reset = w.resets_at !== undefined ? resetAt(w.resets_at, now) : w.resets_in_seconds !== undefined ? resetAt(w.resets_in_seconds, now, { relative: true }) : null;
    windows[windowKind(minutes) ?? fallback] = { used: used / 100, resets_at: reset, window_minutes: minutes };
  }
  return Object.keys(windows).length ? { windows, discovered: {} } : null;
}

export function readLimits(file = limitsFile()) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { providers: {}, discovered: {} };
  }
}

/** Merge what one response revealed into the snapshot. Returns true when the file changed. */
export function recordLimits(providerID, parsed, { file = limitsFile(), now = Date.now() } = {}) {
  if (!parsed) return false;
  const hasWindows = Object.keys(parsed.windows ?? {}).length > 0;
  const hasDiscovered = Object.keys(parsed.discovered ?? {}).length > 0;
  if (!hasWindows && !hasDiscovered) return false;
  const data = readLimits(file);
  data.providers ??= {};
  data.discovered ??= {};
  const at = new Date(now).toISOString();
  if (hasWindows) {
    const prev = data.providers[providerID] ?? {};
    const merged = { ...prev, updated_at: at };
    for (const [kind, w] of Object.entries(parsed.windows)) merged[kind] = mergeWindow(prev[kind], w, now);
    data.providers[providerID] = merged;
  }
  if (hasDiscovered) data.discovered[providerID] = { headers: { ...(data.discovered[providerID]?.headers ?? {}), ...parsed.discovered }, seen_at: at };
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  renameSync(tmp, file);
  return true;
}

/** A newer reading wins, but an unknown reset time or window length never erases a known, still-future one. */
function mergeWindow(prev, next, now) {
  if (!prev) return next;
  const prevReset = prev.resets_at ? Date.parse(prev.resets_at) : NaN;
  const keepReset = next.resets_at == null && prevReset > now;
  return { ...next, resets_at: keepReset ? prev.resets_at : next.resets_at, window_minutes: next.window_minutes ?? prev.window_minutes ?? null };
}

function writeAtomic(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  renameSync(tmp, file);
}

/**
 * OpenCode Go usage, as OpenCode itself reports it (client.experimental.usage.limits()): rolling 5-hour,
 * weekly and monthly meters { percent, limited, resetsAt }. Returns windows for recordLimits.
 */
export function parseGoUsage(go, now = Date.now()) {
  if (!go || typeof go !== "object") return null;
  const windows = {};
  for (const [key, kind, minutes] of [["rolling", "five_hour", 300], ["weekly", "weekly", 10080], ["monthly", "monthly", 43200]]) {
    const m = go[key];
    const pct = num(m?.percent);
    if (pct === null) continue;
    // Always 0-100: guessing "≤ 1 is a fraction" turned 1 % into a full bar.
    const used = m.limited ? 1 : pct / 100;
    windows[kind] = { used: Math.min(1, used), resets_at: resetAt(m.resetsAt, now), window_minutes: minutes, ...(m.limited ? { limited: true } : {}) };
  }
  return Object.keys(windows).length ? { windows, discovered: {} } : null;
}

/** Pause a provider after a quota or rate-limit error, until `until` (ms). */
export function recordCooldown(provider, until, reason, { file = limitsFile(), now = Date.now() } = {}) {
  const data = readLimits(file);
  data.cooldowns ??= {};
  data.cooldowns[provider] = { until: new Date(until).toISOString(), reason: String(reason ?? "").slice(0, 160), at: new Date(now).toISOString() };
  writeAtomic(file, data);
}

/**
 * Whether a provider can take requests now: { available, reason, until }. It cannot when a quota error put
 * it on pause, or when any of its windows is at or above `threshold` (0..1) and has not reset yet.
 */
export function providerStatus(data, provider, { now = Date.now(), threshold = 0.98 } = {}) {
  const pause = data?.cooldowns?.[provider];
  if (pause && Date.parse(pause.until) > now) return { available: false, reason: pause.reason || "quota", until: pause.until };
  const p = data?.providers?.[provider];
  for (const kind of ["five_hour", "weekly", "monthly"]) {
    const w = windowNow(p?.[kind], now);
    if (w && !w.expired && (w.used >= threshold || p[kind].limited)) return { available: false, reason: `${kind} ${Math.round(w.used * 100)}%`, until: w.resets_at };
  }
  return { available: true, reason: null, until: null };
}

/** When a quota error lifts: its retry-after, else the reset of the provider's fullest window, else in an hour. */
export function cooldownUntil(data, provider, retryAfterMs, now = Date.now()) {
  if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) return now + Math.min(retryAfterMs, 8 * 86400e3);
  const p = data?.providers?.[provider];
  const resets = ["five_hour", "weekly", "monthly"].map((k) => p?.[k]).filter((w) => w?.resets_at && w.used >= 0.9).map((w) => Date.parse(w.resets_at)).filter((t) => t > now);
  return resets.length ? Math.min(...resets) : now + 3600e3;
}

/** A window as of `now`: once its reset time passed, the provider has restored it to 0%. */
export function windowNow(w, now = Date.now()) {
  if (!w || typeof w.used !== "number") return null;
  const reset = w.resets_at ? Date.parse(w.resets_at) : NaN;
  if (!Number.isNaN(reset) && reset <= now) return { used: 0, resets_at: null, expired: true };
  return { used: Math.max(0, Math.min(1, w.used)), resets_at: w.resets_at ?? null, expired: false };
}

export function bar(fraction, width = 10) {
  const filled = Math.round(Math.max(0, Math.min(1, fraction)) * width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

function ago(iso, now) {
  const m = Math.round((now - Date.parse(iso)) / 60000);
  if (!Number.isFinite(m)) return "?";
  if (m < 1) return "ahora";
  if (m < 60) return `hace ${m} min`;
  if (m < 48 * 60) return `hace ${Math.round(m / 60)} h`;
  return `hace ${Math.round(m / 1440)} d`;
}

function when(iso, now) {
  if (!iso) return "";
  const d = new Date(iso);
  const sameDay = new Date(now).toDateString() === d.toDateString();
  const hh = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return sameDay ? hh : `${["dom", "lun", "mar", "mié", "jue", "vie", "sáb"][d.getDay()]} ${hh}`;
}

/** Rows for display: [{ provider, label, windows: [{ name, used, resets }], updated }]. */
export function limitRows(data, now = Date.now()) {
  const rows = [];
  for (const [provider, p] of Object.entries(data?.providers ?? {})) {
    const windows = [];
    for (const [kind, name] of [["five_hour", "5h"], ["weekly", "sem"], ["monthly", "mes"]]) {
      const w = windowNow(p[kind], now);
      if (w) windows.push({ name, used: w.used, resets: w.expired ? "reiniciado" : when(w.resets_at, now) });
    }
    if (windows.length) rows.push({ provider, label: PROVIDER_LABELS[provider] ?? provider, windows, updated: ago(p.updated_at, now) });
  }
  return rows.sort((a, b) => a.label.localeCompare(b.label));
}

export function renderLimits(data, { now = Date.now(), discover = false } = {}) {
  const lines = [];
  const rows = limitRows(data, now);
  if (!rows.length) lines.push("No limits seen yet. Claude and ChatGPT appear after a response; OpenCode Go when the OpenCode TUI is open.");
  for (const r of rows) {
    lines.push(`${r.label} (${r.updated})`);
    for (const w of r.windows) lines.push(`  ${w.name.padEnd(4)}${bar(w.used, 20)} ${String(Math.round(w.used * 100)).padStart(3)}%  ${w.resets ? `resets ${w.resets}` : ""}`.trimEnd());
  }
  const paused = Object.entries(data?.cooldowns ?? {}).filter(([, c]) => Date.parse(c.until) > now);
  if (paused.length) {
    lines.push("", "Paused after a quota error (fallback skips them until then):");
    for (const [provider, c] of paused) lines.push(`  ${PROVIDER_LABELS[provider] ?? provider}: until ${c.until} — ${c.reason}`);
  }
  if (discover) {
    lines.push("", "Limit-like headers seen per provider (to confirm formats such as OpenCode Go's):");
    const d = Object.entries(data?.discovered ?? {});
    if (!d.length) lines.push("  (none)");
    for (const [provider, x] of d) {
      lines.push(`  ${provider} (${x.seen_at}):`);
      for (const [k, v] of Object.entries(x.headers ?? {})) lines.push(`    ${k}: ${v}`);
    }
  }
  lines.push("", "Read from the providers' own responses as you use them; between uses the bars show the last value seen.");
  return lines.join("\n");
}

export function hasLimitsFile(env) {
  return existsSync(limitsFile(env));
}
