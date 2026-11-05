import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { DEFAULT_GOVERNANCE, PATHS } from "../../tools/agd/lib/config.mjs";
import { evaluateShell } from "../../tools/agd/lib/policy.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { formatCost, formatTokens, readUsageLog, renderUsage, summarizeUsage, usageEntry } from "../../tools/agd/lib/usage.mjs";

const tui = await import(pathToFileURL(path.resolve("harness/opencode/tui/agd-models/tui.js")).href);

const step = (sessionID, tokens, cost = 0) => ({ sessionID, assistantMessageID: "msg", finish: "stop", cost, tokens: { input: tokens[0], output: tokens[1], reasoning: tokens[2] ?? 0, cache: { read: tokens[3] ?? 0, write: 0 } } });

test("usageEntry joins the step's tokens and cost with the session's route", () => {
  const e = usageEntry(step("s1", [1200, 300, 50, 4000], 0.0123), { agent: "agd-architect", role: "design", model: "openai/gpt-x#high" }, "2026-11-05T10:00:00Z");
  assert.deepEqual(
    { agent: e.agent, role: e.role, model: e.model, input: e.input, output: e.output, reasoning: e.reasoning, cache_read: e.cache_read, cost: e.cost, session: e.session },
    { agent: "agd-architect", role: "design", model: "openai/gpt-x#high", input: 1200, output: 300, reasoning: 50, cache_read: 4000, cost: 0.0123, session: "s1" },
  );
  assert.equal(usageEntry(step("s2", [1, 1])).model, null, "unknown route stays explicit");
});

test("summarizeUsage groups by model, agent, role and day; cache tokens are reported apart", () => {
  const entries = [
    usageEntry(step("a", [1000, 200, 0, 5000], 0.5), { agent: "agd-architect", role: "design", model: "anthropic/claude" }, "2026-11-04T09:00:00Z"),
    usageEntry(step("a", [3000, 1000], 0), { agent: "gentle-ai-worker", role: "implementation", model: "opencode-go/kimi" }, "2026-11-05T09:00:00Z"),
    usageEntry(step("b", [500, 100], 0.1), { agent: "agd-architect", role: "design", model: "anthropic/claude" }, "2026-11-05T10:00:00Z"),
  ];
  const byModel = summarizeUsage(entries);
  assert.deepEqual(byModel.rows.map((r) => [r.key, r.steps, r.tokens]), [["opencode-go/kimi", 1, 4000], ["anthropic/claude", 2, 1800]]);
  assert.equal(byModel.total.cache_read, 5000);
  assert.equal(byModel.total.tokens, 5800, "cache is not counted as processed tokens");
  assert.ok(Math.abs(byModel.total.cost - 0.6) < 1e-9);
  assert.deepEqual(summarizeUsage(entries, { by: "role" }).rows.map((r) => r.key), ["implementation", "design"]);
  assert.deepEqual(summarizeUsage(entries, { by: "day" }).rows.map((r) => r.key), ["2026-11-04", "2026-11-05"]);
  assert.throws(() => summarizeUsage(entries, { by: "color" }), /--by must be one of/);
  const text = renderUsage(byModel, { since: "7d" });
  assert.match(text, /Usage by model \(last 7d\) — 3 model step\(s\) · 5\.8k tokens · \$0\.60/);
  assert.match(text, /\| anthropic\/claude \| 2 \| 1\.5k \| 300 \| 0 \| 5\.0k \| 0 \| \$0\.60 \|/);
  assert.match(text, /not what you pay/);
});

test("formatting helpers", () => {
  assert.deepEqual([0, 999, 1500, 25000, 2_500_000, 25_000_000].map(formatTokens), ["0", "999", "1.5k", "25k", "2.5M", "25M"]);
  assert.deepEqual([0, 0.004, 1.234].map(formatCost), ["$0.00", "<$0.01", "$1.23"]);
  assert.equal(tui.formatTokens(1500), formatTokens(1500), "the TUI copy stays in sync");
  assert.equal(tui.formatCost(0.004), formatCost(0.004));
});

test("agd usage reads .engineering/local/usage.jsonl, filters by --since and is allowed to agents", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agd-usage-"));
  initProject(dir, { name: "usage", bmad: false });
  const cli = path.join(dir, PATHS.vendoredCli);
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: "utf8" });
  assert.match(run("usage").stdout, /No usage recorded yet/);
  mkdirSync(path.join(dir, PATHS.local), { recursive: true });
  const log = path.join(dir, PATHS.usageLog);
  appendFileSync(log, JSON.stringify(usageEntry(step("old", [9, 9]), { model: "x/old" }, "2020-01-01T00:00:00Z")) + "\n");
  appendFileSync(log, JSON.stringify(usageEntry(step("new", [100, 20]), { agent: "build", model: "x/new" })) + "\nnot json\n");
  assert.equal(readUsageLog(dir).length, 2, "malformed lines are skipped");
  const recent = run("usage", "--since", "1d", "--json");
  assert.equal(recent.status, 0, recent.stderr);
  assert.deepEqual(JSON.parse(recent.stdout).rows.map((r) => r.key), ["x/new"]);
  assert.match(run("usage", "--by", "agent").stdout, /\| build \| 1 \|/);
  assert.notEqual(run("usage", "--by", "color").status, 0);
  assert.equal(evaluateShell(DEFAULT_GOVERNANCE, "node .engineering/agd/agd.mjs usage --since 7d", { agent: "gentle-ai-worker" }).effect, null, "read-only: agents may run it");
});

test("sidebar: usage per model for the session family, plus project totals", () => {
  const msg = (model, input, output, extra = {}) => ({ type: "assistant", model, tokens: { input, output, reasoning: extra.reasoning ?? 0, cache: { read: extra.cache ?? 0, write: 0 } }, cost: extra.cost });
  const rows = tui.usageByModel([
    { type: "user" },
    msg({ providerID: "openai", id: "gpt-6.1-terra", variant: "high" }, 15000, 2000, { reasoning: 1100, cache: 40000, cost: 0.21 }),
    msg({ providerID: "anthropic", id: "claude-sonnet", variant: "default" }, 900, 100),
    { type: "assistant", model: { providerID: "x", id: "pending" } },
  ]);
  assert.deepEqual(rows.map((r) => [r.model, r.tokens]), [["gpt-6.1-terra#high", 18100], ["claude-sonnet", 1000]]);
  const now = Date.parse("2026-11-05T12:00:00Z");
  const log = [
    JSON.stringify({ ts: "2026-11-05T08:00:00Z", event: "usage", input: 1000, output: 500, reasoning: 0, cost: 0.5 }),
    JSON.stringify({ ts: "2026-11-01T08:00:00Z", event: "usage", input: 2000, output: 0, reasoning: 0, cost: 0 }),
    "garbage",
  ].join("\n");
  const project = { today: tui.usageTotals(log, Date.parse("2026-11-05T00:00:00Z")), week: tui.usageTotals(log, now - 7 * 86400e3) };
  assert.deepEqual([project.today.tokens, project.week.tokens], [1500, 3500]);
  const lines = tui.sidebarLines(rows, project).map((l) => l.text.trimEnd());
  assert.deepEqual(lines, [
    "Consumo",
    "gpt-6.1-terra#high          18k",
    "  ent 15k · sal 3.1k · caché 40k · $0.21",
    "claude-sonnet              1.0k",
    "  ent 900 · sal 100",
    "Sesión                      19k · $0.21",
    "Proyecto hoy               1.5k · $0.50",
    "Proyecto 7 días            3.5k · $0.50",
  ]);
  assert.ok(lines.every((l) => l.length <= 42), "fits the sidebar");
  assert.deepEqual(tui.sidebarLines([], null).map((l) => l.text), ["Consumo", "Sin respuestas en esta sesión"]);
});
