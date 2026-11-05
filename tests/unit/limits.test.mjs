import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { bar, limitRows, limitsFile, parseLimitHeaders, parseRateLimitFrame, readLimits, recordLimits, renderLimits, stateDir } from "../../tools/agd/lib/limits.mjs";
import { evaluateShell } from "../../tools/agd/lib/policy.mjs";
import { DEFAULT_GOVERNANCE } from "../../tools/agd/lib/config.mjs";

const tui = await import(pathToFileURL(path.resolve("harness/opencode/tui/agd-models/tui.js")).href);
const NOW = Date.parse("2026-11-05T12:00:00Z");
const nowS = NOW / 1000;

test("Claude unified headers: 5-hour and 7-day utilization (0..1) with epoch resets", () => {
  const { windows, discovered } = parseLimitHeaders(
    new Headers({
      "anthropic-ratelimit-unified-5h-utilization": "0.78",
      "anthropic-ratelimit-unified-5h-reset": String(nowS + 3600),
      "anthropic-ratelimit-unified-7d-utilization": "0.31",
      "anthropic-ratelimit-unified-7d-reset": String(nowS + 4 * 86400),
      "anthropic-ratelimit-unified-status": "allowed",
      authorization: "Bearer secret",
      "set-cookie": "x=y",
    }),
    NOW,
  );
  assert.deepEqual(windows.five_hour, { used: 0.78, resets_at: "2026-11-05T13:00:00.000Z", window_minutes: 300 });
  assert.equal(windows.weekly.used, 0.31);
  assert.equal(windows.weekly.resets_at, "2026-11-09T12:00:00.000Z");
  assert.ok("anthropic-ratelimit-unified-status" in discovered, "unknown limit headers are kept for discovery");
  assert.ok(!Object.keys(discovered).some((k) => /authorization|cookie/.test(k)), "never keeps credentials");
});

test("Codex headers: primary/secondary percent, classified by window length; relative or absolute resets", () => {
  const { windows } = parseLimitHeaders(
    {
      "X-Codex-Primary-Used-Percent": "42.5",
      "x-codex-primary-window-minutes": "300",
      "x-codex-primary-reset-after-seconds": "5400",
      "x-codex-secondary-used-percent": "93",
      "x-codex-secondary-window-minutes": "10080",
      "x-codex-secondary-reset-at": String(nowS + 86400),
    },
    NOW,
  );
  assert.deepEqual(windows.five_hour, { used: 0.425, resets_at: "2026-11-05T13:30:00.000Z", window_minutes: 300 });
  assert.deepEqual(windows.weekly, { used: 0.93, resets_at: "2026-11-06T12:00:00.000Z", window_minutes: 10080 });
  assert.deepEqual(parseLimitHeaders({ "content-type": "text/event-stream" }, NOW), { windows: {}, discovered: {} });
});

test("rate_limits in a streamed frame (Codex over WebSocket/SSE)", () => {
  const frame = JSON.stringify({ type: "codex.rate_limits", rate_limits: { primary: { used_percent: 10, window_minutes: 300, resets_in_seconds: 60 }, secondary: { used_percent: 55, window_minutes: 10080, resets_at: nowS + 7200 } } });
  const parsed = parseRateLimitFrame(`data: ${frame}`, NOW);
  assert.equal(parsed.windows.five_hour.used, 0.1);
  assert.equal(parsed.windows.five_hour.resets_at, "2026-11-05T12:01:00.000Z");
  assert.equal(parsed.windows.weekly.used, 0.55);
  assert.equal(parseRateLimitFrame('{"type":"response.output_text.delta"}', NOW), null);
  assert.equal(parseRateLimitFrame("rate_limits but not json", NOW), null);
});

test("a newer reading without a reset time keeps the known reset time (Codex frame after headers)", () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-limits-")), "agd", "limits.json");
  recordLimits("openai", parseLimitHeaders({ "x-codex-primary-used-percent": "0", "x-codex-primary-window-minutes": "300", "x-codex-primary-reset-after-seconds": "3600" }, NOW), { file, now: NOW });
  recordLimits("openai", { windows: { five_hour: { used: 0.01, resets_at: null, window_minutes: null } }, discovered: {} }, { file, now: NOW + 1000 });
  const w = readLimits(file).providers.openai.five_hour;
  assert.equal(w.used, 0.01, "takes the newer usage");
  assert.equal(w.resets_at, new Date(NOW + 3600e3).toISOString(), "keeps the reset time it already knew");
  assert.equal(w.window_minutes, 300);
});

test("snapshot per provider in the user's state dir; expired windows read as reset", () => {
  assert.equal(stateDir({ AGD_STATE_DIR: "/x" }), "/x");
  assert.equal(stateDir({ XDG_STATE_HOME: "/s" }, "linux"), path.join("/s", "agd"));
  assert.equal(stateDir({ LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, "win32"), path.join("C:\\Users\\u\\AppData\\Local", "agd"));
  for (const [env, platform] of [[{ XDG_STATE_HOME: "/s" }, "linux"], [{ LOCALAPPDATA: "C:\\L" }, "win32"], [{ AGD_STATE_DIR: "/x" }, "darwin"]]) {
    assert.equal(tui.limitsPath(env, platform), limitsFile(env, platform), `the TUI reads the same file (${platform})`);
  }

  const file = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-limits-")), "agd", "limits.json");
  assert.equal(recordLimits("anthropic", { windows: {}, discovered: {} }, { file }), false, "nothing to record");
  recordLimits("anthropic", parseLimitHeaders({ "anthropic-ratelimit-unified-5h-utilization": "0.5", "anthropic-ratelimit-unified-5h-reset": String(nowS - 10) }, NOW), { file, now: NOW });
  recordLimits("anthropic", parseLimitHeaders({ "anthropic-ratelimit-unified-7d-utilization": "0.2", "anthropic-ratelimit-unified-7d-reset": String(nowS + 86400) }, NOW), { file, now: NOW });
  recordLimits("openai", parseLimitHeaders({ "x-codex-primary-used-percent": "91", "x-codex-primary-window-minutes": "300" }, NOW), { file, now: NOW });
  const data = readLimits(file);
  assert.deepEqual(Object.keys(data.providers.anthropic).sort(), ["five_hour", "updated_at", "weekly"], "windows merge across responses");
  const rows = limitRows(data, NOW);
  assert.deepEqual(rows.map((r) => r.label), ["ChatGPT", "Claude"]);
  assert.deepEqual(rows[1].windows.map((w) => [w.name, w.used, w.resets]), [["5h", 0, "reiniciado"], ["sem", 0.2, rows[1].windows[1].resets]]);
  assert.match(renderLimits(data, { now: NOW, discover: true }), /Claude \(ahora\)[\s\S]*sem\s+████░+\s+20%/);
  assert.match(readFileSync(file, "utf8"), /"openai"/);
  assert.equal(readLimits(path.join(path.dirname(file), "missing.json")).providers && true, true);
});

test("bars and sidebar lines", () => {
  assert.deepEqual([0, 0.04, 0.5, 1, 1.3].map((f) => bar(f)), ["░░░░░░░░░░", "░░░░░░░░░░", "█████░░░░░", "██████████", "██████████"]);
  assert.equal(tui.bar(0.5), bar(0.5));
  const data = {
    providers: {
      anthropic: { five_hour: { used: 0.78, resets_at: "2026-11-05T13:00:00Z" }, weekly: { used: 0.31, resets_at: "2026-11-05T11:00:00Z" }, updated_at: "2026-11-05T11:57:00Z" },
      openai: { weekly: { used: 0.95, resets_at: null }, updated_at: "2026-11-05T09:00:00Z" },
    },
  };
  const lines = tui.limitLines(data, NOW);
  const text = lines.map((l) => l.text);
  assert.equal(text[0], "Límites");
  assert.match(text[1], /^ChatGPT\s+hace 3 h$/);
  assert.match(text[2], /^ {2}sem ██████████ {2}95%$/);
  assert.equal(lines[2].tone, "title", "90 % or more is highlighted");
  assert.match(text[3], /^Claude\s+hace 3 min$/);
  assert.match(text[4], /^ {2}5h {2}████████░░ {2}78% {2}\d\d:\d\d$/);
  assert.match(text[5], /^ {2}sem ░{10} {3}0% {2}reiniciado$/);
  assert.ok(text.every((t) => t.length <= 40), "fits the sidebar");
  assert.deepEqual(tui.limitLines(null, NOW).map((l) => l.text), ["Límites", "Aparecen al usar cada proveedor"]);
});

test("agents may read the limits (read-only command)", () => {
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, "node .engineering/agd/agd.mjs limits --discover", { agent: "gentle-ai-worker" }).effect, null);
});
