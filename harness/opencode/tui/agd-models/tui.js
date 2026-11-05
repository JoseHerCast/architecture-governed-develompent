// AGD · model policy from the OpenCode TUI (/modelos, also in the command palette), and token/cost
// usage per model in the session sidebar ("Consumo").
//
// Edits the governed project's .engineering/models.json — the single model policy — through menus:
// which model each role prefers, which alternatives are allowed, which role each agent has, the routing
// mode and the auxiliary models. BMAD skills run with the model of the design agent that invokes them
// (agd-analyst, agd-architect), so they are configured through those agents' roles.
//
// The policy is human-only: agents cannot edit it (guard + permissions), and this plugin only acts on a
// person's choices in the UI, always after an explicit confirmation. Verified against @opencode/cli 2.2.5.
// Self-contained on purpose: OpenCode's TUI plugin loader does not resolve relative imports that leave
// the plugin directory, so the few helpers it needs are inlined here (kept in sync with tools/agd/lib).
//
// The sidebar section adds up the assistant messages (model, tokens, cost) of the session and its
// subagents, plus the project totals of .engineering/local/usage.jsonl, which the guard plugin writes.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const MODELS_FILE = ".engineering/models.json";
const USAGE_FILE = ".engineering/local/usage.jsonl";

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

function shortModel(model) {
  if (!model) return "?";
  const id =
    typeof model === "string"
      ? model.split("/").slice(1).join("/") || model
      : `${model.id ?? model.modelID}${model.variant && model.variant !== "default" ? `#${model.variant}` : ""}`;
  return id.length > 24 ? `${id.slice(0, 23)}…` : id;
}

/** Usage per model from assistant messages, most tokens first. */
export function usageByModel(messages) {
  const rows = new Map();
  for (const m of messages) {
    if (m?.type !== "assistant" || !m.tokens) continue;
    const key = shortModel(m.model);
    const r = rows.get(key) ?? { model: key, steps: 0, input: 0, output: 0, reasoning: 0, cache: 0, cost: 0, tokens: 0 };
    r.steps++;
    r.input += m.tokens.input ?? 0;
    r.output += m.tokens.output ?? 0;
    r.reasoning += m.tokens.reasoning ?? 0;
    r.cache += (m.tokens.cache?.read ?? 0) + (m.tokens.cache?.write ?? 0);
    r.cost += Number(m.cost ?? 0) || 0;
    r.tokens = r.input + r.output + r.reasoning;
    rows.set(key, r);
  }
  return [...rows.values()].sort((a, b) => b.tokens - a.tokens);
}

/** Totals of usage.jsonl lines at or after `since` (ms). */
export function usageTotals(text, since) {
  const t = { steps: 0, tokens: 0, cost: 0 };
  for (const line of String(text ?? "").split("\n")) {
    if (!line) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e?.event !== "usage" || !(Date.parse(e.ts) >= since)) continue;
    t.steps++;
    t.tokens += (e.input ?? 0) + (e.output ?? 0) + (e.reasoning ?? 0);
    t.cost += Number(e.cost ?? 0) || 0;
  }
  return t;
}

/** Sidebar lines: [{ text, tone: "title" | "base" | "muted" }]. */
export function sidebarLines(rows, project) {
  const lines = [{ text: "Consumo", tone: "title" }];
  if (!rows.length) lines.push({ text: "Sin respuestas en esta sesión", tone: "muted" });
  for (const r of rows) {
    lines.push({ text: `${r.model.padEnd(24)} ${formatTokens(r.tokens).padStart(6)}`, tone: "base" });
    const parts = [`ent ${formatTokens(r.input)}`, `sal ${formatTokens(r.output + r.reasoning)}`];
    if (r.cache) parts.push(`caché ${formatTokens(r.cache)}`);
    if (r.cost > 0) parts.push(formatCost(r.cost));
    lines.push({ text: `  ${parts.join(" · ")}`, tone: "muted" });
  }
  if (rows.length > 1) {
    const tokens = rows.reduce((n, r) => n + r.tokens, 0);
    const cost = rows.reduce((n, r) => n + r.cost, 0);
    lines.push({ text: `${"Sesión".padEnd(24)} ${formatTokens(tokens).padStart(6)}${cost > 0 ? ` · ${formatCost(cost)}` : ""}`, tone: "base" });
  }
  if (project) {
    for (const [label, t] of [["Proyecto hoy", project.today], ["Proyecto 7 días", project.week]]) {
      lines.push({ text: `${label.padEnd(24)} ${formatTokens(t.tokens).padStart(6)}${t.cost > 0 ? ` · ${formatCost(t.cost)}` : ""}`, tone: "muted" });
    }
  }
  return lines;
}

function findProjectRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(dir, ".engineering/governance.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function stripJsonc(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && n === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && n === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else out += c;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

function parseModelRef(ref) {
  if (typeof ref !== "string" || !ref.includes("/")) return null;
  const [main, variant] = ref.split("#");
  const slash = main.indexOf("/");
  return { providerID: main.slice(0, slash), id: main.slice(slash + 1), variant: variant || undefined };
}

function formatModelRef(m) {
  if (!m) return "?";
  const variant = m.variant && m.variant !== "default" ? `#${m.variant}` : "";
  return `${m.providerID}/${m.id ?? m.modelID}${variant}`;
}

// --- Subscription limits (same file and rules as tools/agd/lib/limits.mjs) ----------------------------
const PROVIDER_LABELS = { anthropic: "Claude", openai: "ChatGPT", "opencode-go": "OpenCode Go", opencode: "OpenCode Go" };

export function limitsPath(env = process.env, platform = process.platform) {
  if (env.AGD_STATE_DIR) return path.join(env.AGD_STATE_DIR, "limits.json");
  const base =
    platform === "win32"
      ? path.join(env.LOCALAPPDATA || path.join(env.USERPROFILE || "", "AppData", "Local"), "agd")
      : path.join(env.XDG_STATE_HOME || path.join(env.HOME || "", ".local", "state"), "agd");
  return path.join(base, "limits.json");
}

export function bar(fraction, width = 10) {
  const filled = Math.round(Math.max(0, Math.min(1, fraction)) * width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

function clock(iso, now) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hh = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return new Date(now).toDateString() === d.toDateString() ? hh : `${["dom", "lun", "mar", "mié", "jue", "vie", "sáb"][d.getDay()]} ${hh}`;
}

function ago(iso, now) {
  const m = Math.round((now - Date.parse(iso)) / 60000);
  if (!Number.isFinite(m)) return "";
  if (m < 1) return "ahora";
  if (m < 60) return `hace ${m} min`;
  return m < 48 * 60 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} d`;
}

/** Sidebar lines for the limits snapshot: a 0–100 % bar per provider for the 5-hour and weekly windows. */
export function limitLines(data, now = Date.now(), profile = null) {
  const lines = [{ text: profile ? `Límites · perfil ${profile}` : "Límites", tone: "title" }];
  const providers = Object.entries(data?.providers ?? {}).sort(([a], [b]) => (PROVIDER_LABELS[a] ?? a).localeCompare(PROVIDER_LABELS[b] ?? b));
  let shown = 0;
  for (const [id, p] of providers) {
    const rows = [];
    for (const [kind, name] of [["five_hour", "5h"], ["weekly", "sem"], ["monthly", "mes"]]) {
      const w = p?.[kind];
      if (!w || typeof w.used !== "number") continue;
      const reset = w.resets_at ? Date.parse(w.resets_at) : NaN;
      const expired = !Number.isNaN(reset) && reset <= now;
      const used = expired ? 0 : Math.max(0, Math.min(1, w.used));
      const pct = Math.round(used * 100);
      rows.push({ text: `  ${name.padEnd(4)}${bar(used)} ${String(pct).padStart(3)}%  ${expired ? "reiniciado" : clock(w.resets_at, now)}`.trimEnd(), tone: pct >= 90 ? "title" : "base" });
    }
    if (!rows.length) continue;
    const label = PROVIDER_LABELS[id] ?? id;
    lines.push({ text: `${label.padEnd(18)}${ago(p.updated_at, now).padStart(12)}`, tone: "muted" }, ...rows);
    shown++;
  }
  if (!shown) lines.push({ text: "Aparecen al usar cada proveedor", tone: "muted" });
  for (const [id, c] of Object.entries(data?.cooldowns ?? {})) {
    if (!(Date.parse(c.until) > now)) continue;
    lines.push({ text: `${(PROVIDER_LABELS[id] ?? id).slice(0, 14)} en pausa hasta ${clock(c.until, now)}`, tone: "title" });
  }
  return lines;
}

/** OpenCode Go meters from OpenCode's own usage API ({ rolling, weekly, monthly }) as limits.json windows. */
export function goWindows(go, now = Date.now()) {
  const windows = {};
  for (const [key, kind, minutes] of [["rolling", "five_hour", 300], ["weekly", "weekly", 10080], ["monthly", "monthly", 43200]]) {
    const m = go?.[key];
    const pct = Number(m?.percent);
    if (!m || !Number.isFinite(pct)) continue;
    // Always 0-100: guessing "≤ 1 is a fraction" turned 1 % into a full bar.
    const fraction = pct / 100;
    const reset = Number(m.resetsAt);
    const resetsAt = Number.isFinite(reset) && reset > 0 ? new Date(reset > 1e12 ? reset : reset * 1000).toISOString() : null;
    windows[kind] = { used: m.limited ? 1 : Math.min(1, fraction), resets_at: resetsAt, window_minutes: minutes, ...(m.limited ? { limited: true } : {}) };
  }
  return windows;
}

/** Store OpenCode Go's windows in the shared limits file (the guard reads it to skip an exhausted Go). */
export function recordGoWindows(file, windows, now = Date.now()) {
  if (!Object.keys(windows).length) return false;
  let data = {};
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    data = {};
  }
  data.providers ??= {};
  data.providers["opencode-go"] = { ...windows, updated_at: new Date(now).toISOString() };
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  renameSync(tmp, file);
  return true;
}

const FAMILY_LABELS = { claude: "Claude", gpt: "GPT", go: "OpenCode Go" };

/** Fallback chain of a role in a profile (same rule as tools/agd/lib/profiles.mjs buildChain). */
export function profileChain(policy, role, profileName) {
  const fallback = { order: ["claude", "gpt", "go"], cushion: "go", ...(policy.fallback ?? {}) };
  const profile = policy.profiles?.[profileName] ?? {};
  const primary = profile.primary?.[role] ?? profile.primary?.["*"] ?? fallback.order[0];
  const entry = policy.catalog?.[role] ?? {};
  const list = (f) => [entry[f] ?? []].flat();
  const others = fallback.order.filter((f) => f !== primary && f !== fallback.cushion);
  const chain =
    primary === fallback.cushion
      ? [...list(primary).slice(0, 1), ...others.flatMap(list), ...list(primary).slice(1)]
      : [...list(primary), ...others.flatMap(list), ...list(fallback.cushion)];
  return { primary, chain: [...new Set(chain)] };
}

/** The active profile of a models.json policy (null without profiles). */
export function activeProfile(policy) {
  if (!policy?.profiles || !policy?.catalog || !Object.keys(policy.profiles).length) return null;
  return policy.profile && policy.profiles[policy.profile] ? policy.profile : Object.keys(policy.profiles)[0];
}

/** "Consumo" in the session sidebar. Rendered with OpenTUI's Solid runtime, which the TUI hands to plugins. */
async function setupSidebar(ctx, root) {
  if (typeof ctx.ui?.slot !== "function" || !ctx.data?.session?.message) return;
  let solid;
  try {
    solid = await import("@opentui/solid");
  } catch {
    return; // not running inside the OpenCode TUI
  }
  const { createElement, insert, setProp } = solid;
  const [tick, bump] = ctx.storage.memory("agd-usage", { initial: { n: 0 } });
  ctx.data.on?.("session.step.ended", () => bump((d) => void d.n++));

  const requested = new Set();
  const familyMessages = (sessionID) => {
    const top = ctx.data.session.root?.(sessionID) ?? sessionID;
    const ids = new Set([top, sessionID, ...(ctx.data.session.family?.(top) ?? [])]);
    const out = [];
    for (const id of ids) {
      const list = ctx.data.session.message.list(id);
      if (!list && !requested.has(id)) {
        requested.add(id);
        void ctx.data.session.message.sync(id).catch(() => {});
      }
      out.push(...(list ?? []));
    }
    return out;
  };

  let cache = { mtime: -1, today: null, week: null, day: "" };
  const projectTotals = () => {
    const r = root();
    if (!r) return null;
    const file = path.join(r, USAGE_FILE);
    let mtime = 0;
    try {
      mtime = statSync(file).mtimeMs;
    } catch {
      mtime = 0;
    }
    const day = new Date().toDateString();
    if (mtime !== cache.mtime || day !== cache.day) {
      const text = mtime ? readFileSync(file, "utf8") : "";
      const midnight = new Date();
      midnight.setHours(0, 0, 0, 0);
      cache = { mtime, day, today: usageTotals(text, midnight.getTime()), week: usageTotals(text, Date.now() - 7 * 86400e3) };
    }
    return { today: cache.today, week: cache.week };
  };

  let limitsCache = { mtime: -1, data: null };
  const limitsData = () => {
    const file = limitsPath();
    let mtime = 0;
    try {
      mtime = statSync(file).mtimeMs;
    } catch {
      mtime = 0;
    }
    if (mtime !== limitsCache.mtime) {
      let data = null;
      try {
        data = mtime ? JSON.parse(readFileSync(file, "utf8")) : null;
      } catch {
        data = null;
      }
      limitsCache = { mtime, data };
    }
    return limitsCache.data;
  };
  // OpenCode Go reports its own usage (client.experimental.usage.limits): no headers needed.
  let goAt = 0;
  const pollGo = async () => {
    if (Date.now() - goAt < 30000) return;
    goAt = Date.now();
    try {
      const usage = ctx.client?.experimental?.usage ?? ctx.client?.usage;
      if (typeof usage?.limits !== "function") return;
      const res = await usage.limits({});
      if (res?.data?.go && recordGoWindows(limitsPath(), goWindows(res.data.go))) bump((d) => void d.n++);
    } catch {
      // no OpenCode Go subscription, or offline: the section simply shows no Go bars
    }
  };
  void pollGo();
  ctx.data.on?.("session.step.ended", () => void pollGo());

  let policyCache = { mtime: -1, name: null };
  const profileNow = () => {
    const r = root();
    if (!r) return null;
    const file = path.join(r, MODELS_FILE);
    let mtime = 0;
    try {
      mtime = statSync(file).mtimeMs;
    } catch {
      return null;
    }
    if (mtime !== policyCache.mtime) {
      let name = null;
      try {
        name = activeProfile(JSON.parse(stripJsonc(readFileSync(file, "utf8"))));
      } catch {
        name = null;
      }
      policyCache = { mtime, name };
    }
    return policyCache.name;
  };

  // Resets happen without any response; refresh the bars (and OpenCode Go's meters) every minute too.
  const timer = setInterval(() => {
    bump((d) => void d.n++);
    void pollGo();
  }, 60000);
  timer.unref?.();

  const line = ({ text, tone }) => {
    const el = createElement("text");
    setProp(el, "fg", tone === "muted" ? ctx.theme.text.muted : ctx.theme.text.base);
    if (tone === "title") setProp(el, "attributes", 1); // bold
    insert(el, text);
    return el;
  };

  ctx.ui.slot({
    append: "sidebar.content",
    render: (input) => {
      const box = createElement("box");
      setProp(box, "flexDirection", "column");
      insert(box, () => {
        void tick.n; // re-render after every model step
        let lines;
        try {
          lines = [...limitLines(limitsData(), Date.now(), profileNow()), { text: " ", tone: "muted" }, ...sidebarLines(usageByModel(familyMessages(input.sessionID)), projectTotals())];
        } catch (error) {
          lines = [{ text: "Consumo", tone: "title" }, { text: `No disponible: ${String(error?.message ?? error).slice(0, 60)}`, tone: "muted" }];
        }
        return lines.map(line);
      });
      return box;
    },
  });
}

const DESIGN_AGENTS =["agd-analyst", "agd-architect", "agd-reviewer"];
const MODES = {
  observe: "Solo registra qué modelo usa cada agente",
  correct: "Asigna el modelo del rol y corrige delegaciones; no bloquea",
  enforce: "Además bloquea cualquier petición fuera del rol",
};

function category(agents) {
  if (agents.some((a) => DESIGN_AGENTS.includes(a))) return "Diseño · BMAD (agentes agd)";
  if (agents.some((a) => /^(gentle|jd-|review-)/.test(a))) return "Gentle AI (implementación y revisión)";
  return "Otros";
}

export default {
  id: "agd-models",
  setup(ctx) {
    const ui = ctx.ui;
    const location = () => ctx.location ?? ctx.data?.location?.default?.();
    const root = () => findProjectRoot(location()?.directory ?? process.cwd());

    const listOrSync = async (collection) => {
      const loc = location();
      let items = collection.list(loc);
      if (!items) {
        await collection.sync(loc).catch(() => {});
        items = collection.list(loc);
      }
      return items ?? [];
    };

    const read = (r) => {
      const file = path.join(r, MODELS_FILE);
      return existsSync(file) ? JSON.parse(stripJsonc(readFileSync(file, "utf8"))) : { schema_version: 1, mode: "correct", roles: {}, agents: {} };
    };

    const save = async (r, policy, summary) => {
      const ok = await ui.dialog.confirm({ title: "¿Guardar la política de modelos?", message: `${summary}\n\nSe escribe en ${MODELS_FILE} (política del proyecto, revisada en Git).`, label: { confirm: "Guardar", cancel: "Cancelar" } });
      if (!ok) return false;
      writeFileSync(path.join(r, MODELS_FILE), JSON.stringify(policy, null, 2) + "\n");
      let applied = true;
      try {
        await ctx.client.location.reload();
      } catch {
        applied = false;
      }
      ui.toast.show({ variant: "success", title: "Política de modelos guardada", message: applied ? "Aplicada: OpenCode recargó los agentes." : "Reinicia OpenCode para aplicarla a los agentes principales." });
      return true;
    };

    const pickModel = async (title, current) => {
      const models = (await listOrSync(ctx.data.location.model)).filter((m) => m.enabled !== false && m.status !== "deprecated" && (!m.type || m.type === "chat"));
      if (!models.length) {
        await ui.dialog.alert({ title: "Sin modelos disponibles", message: "Conecta tus proveedores primero (opencode auth login …)." });
        return undefined;
      }
      const currentRef = current ? parseModelRef(current) : null;
      const chosen = await ui.dialog.select({
        title,
        placeholder: "Buscar modelo…",
        current: currentRef ? models.find((m) => m.providerID === currentRef.providerID && m.id === currentRef.id) : undefined,
        options: models.map((m) => ({ title: m.name || m.id, value: m, category: m.providerID, description: `${m.providerID}/${m.id}`, footer: m.variants?.length ? `${m.variants.length} variantes` : undefined })),
      });
      if (!chosen) return undefined;
      let variant;
      if (chosen.variants?.length) {
        variant = await ui.dialog.select({
          title: `Variante de ${chosen.name || chosen.id}`,
          current: currentRef?.variant ?? "",
          options: [{ title: "Por defecto del modelo", value: "" }, ...chosen.variants.map((v) => ({ title: v.id, value: v.id }))],
        });
        if (variant === undefined) return undefined;
      }
      return `${chosen.providerID}/${chosen.id}${variant ? `#${variant}` : ""}`;
    };

    // With profiles: each role has one model list per family (catalog); the profile picks the first family.
    const editRoleProfiles = async (r, policy, role) => {
      const profile = activeProfile(policy);
      const { primary, chain } = profileChain(policy, role, profile);
      const entry = policy.catalog[role] ?? {};
      const action = await ui.dialog.select({
        title: `Rol ${role} · perfil ${profile} · empieza con ${FAMILY_LABELS[primary] ?? primary}`,
        options: [
          ...Object.keys(FAMILY_LABELS).map((f) => ({ title: `Modelo de ${FAMILY_LABELS[f]}`, value: `family:${f}`, description: [entry[f] ?? []].flat()[0] ?? "(ninguno)", category: "Catálogo del rol" })),
          { title: "Ver la cadena de fallback", value: "chain", description: `${chain.length} modelos, termina en ${chain.at(-1) ?? "?"}`, category: "Ver" },
        ],
      });
      if (!action) return;
      if (action === "chain") {
        await ui.dialog.alert({ title: `Cadena de ${role} (perfil ${profile})`, message: chain.map((m, i) => `${i + 1}. ${m}`).join("\n") || "Sin modelos" });
        return;
      }
      const family = action.slice("family:".length);
      const current = [entry[family] ?? []].flat();
      const ref = await pickModel(`Modelo de ${FAMILY_LABELS[family]} para ${role}`, current[0]);
      if (!ref) return;
      const next = structuredClone(policy);
      next.catalog[role] ??= {};
      next.catalog[role][family] = [ref, ...current.filter((m) => m !== ref)];
      if (await save(r, next, `${role} · ${FAMILY_LABELS[family]}: ${current[0] ?? "(ninguno)"} → ${ref}`)) Object.assign(policy, next);
    };

    const editProfile = async (r, policy) => {
      const active = activeProfile(policy);
      const name = await ui.dialog.select({
        title: "Perfil de modelos",
        current: active,
        options: Object.entries(policy.profiles).map(([n, p]) => ({
          title: n,
          value: n,
          description: p.description ?? "",
          footer: Object.keys(policy.catalog).map((role) => FAMILY_LABELS[profileChain(policy, role, n).primary]?.split(" ")[0] ?? "?").join("·"),
        })),
      });
      if (!name || name === active) return;
      const next = { ...structuredClone(policy), profile: name };
      if (await save(r, next, `Perfil: ${active} → ${name}\nCada rol empieza con la familia del perfil y cae a Claude → GPT → OpenCode Go.`)) Object.assign(policy, next);
    };

    const editRole = async (r, policy, role) => {
      if (activeProfile(policy) && policy.catalog?.[role]) return editRoleProfiles(r, policy, role);
      const def = (policy.roles[role] ??= { models: [] });
      const agents = Object.entries(policy.agents ?? {}).filter(([, x]) => x === role).map(([a]) => a);
      const action = await ui.dialog.select({
        title: `Rol ${role} · ${agents.join(", ") || "sin agentes"}`,
        options: [
          { title: "Cambiar el modelo preferido", value: "preferred", description: def.models[0] ?? "(ninguno)" },
          { title: "Agregar una alternativa permitida", value: "add", description: "En modo enforce, solo estos modelos pueden atender al rol" },
          ...def.models.slice(1).map((m) => ({ title: `Quitar alternativa ${m}`, value: `remove:${m}`, category: "Alternativas" })),
        ],
      });
      if (!action) return;
      const next = structuredClone(policy);
      const models = next.roles[role].models;
      let summary;
      if (action === "preferred" || action === "add") {
        const ref = await pickModel(action === "preferred" ? `Modelo preferido para ${role}` : `Alternativa para ${role}`, action === "preferred" ? def.models[0] : undefined);
        if (!ref) return;
        const rest = models.filter((m) => m !== ref);
        next.roles[role].models = action === "preferred" ? [ref, ...rest] : [...models.filter((m) => m !== ref), ref];
        summary = action === "preferred" ? `${role}: preferido ${def.models[0] ?? "(ninguno)"} → ${ref}` : `${role}: nueva alternativa ${ref}`;
      } else {
        const ref = action.slice("remove:".length);
        next.roles[role].models = models.filter((m) => m !== ref);
        summary = `${role}: quitar alternativa ${ref}`;
      }
      summary += `\nAgentes afectados: ${agents.join(", ") || "ninguno"}`;
      if (await save(r, next, summary)) Object.assign(policy, next);
    };

    const assignAgent = async (r, policy) => {
      const agents = await listOrSync(ctx.data.location.agent);
      const agent = await ui.dialog.select({
        title: "¿Qué agente?",
        placeholder: "Buscar agente…",
        options: agents
          .filter((a) => !["title", "summary", "compaction"].includes(a.id))
          .map((a) => {
            const roles = policy.agents?.[a.id];
            return { title: a.id, value: a.id, category: category([a.id]), description: roles ? `rol ${roles}` : "sin rol (usa el modelo de la sesión)", footer: a.model ? formatModelRef(a.model) : undefined };
          }),
      });
      if (!agent) return;
      const role = await ui.dialog.select({
        title: `Rol para ${agent}`,
        current: policy.agents?.[agent],
        options: [
          ...Object.entries(policy.roles ?? {}).map(([name, d]) => ({ title: name, value: name, description: d.models?.[0] ?? "(sin modelo)", category: category(Object.entries(policy.agents ?? {}).filter(([, x]) => x === name).map(([a]) => a)) })),
          { title: "Crear un rol nuevo…", value: "\u0000new", category: "Nuevo" },
          ...(policy.agents?.[agent] ? [{ title: "Quitar el rol (sin gobernar)", value: "\u0000none", category: "Nuevo" }] : []),
        ],
      });
      if (!role) return;
      const next = structuredClone(policy);
      next.agents ??= {};
      let target = role;
      if (role === "\u0000new") {
        const name = (await ui.dialog.prompt({ title: "Nombre del rol", placeholder: "p. ej. implementation-heavy" }))?.trim();
        if (!name) return;
        const ref = await pickModel(`Modelo preferido para ${name}`);
        if (!ref) return;
        next.roles[name] = { models: [ref] };
        target = name;
      }
      if (role === "\u0000none") delete next.agents[agent];
      else next.agents[agent] = target;
      if (await save(r, next, role === "\u0000none" ? `${agent}: sin rol` : `${agent} → rol ${target} (${next.roles[target].models[0]})`)) Object.assign(policy, next);
    };

    const editAux = async (r, policy) => {
      const aux = policy.auxiliary_models ?? {};
      const helper = await ui.dialog.select({
        title: "Modelos auxiliares de OpenCode",
        options: ["title", "summary"].map((h) => ({ title: h === "title" ? "Títulos de sesión" : "Resúmenes", value: h, description: aux[h] ?? "usa el modelo del agente principal" })),
      });
      if (!helper) return;
      const ref = await pickModel(`Modelo para ${helper}`, aux[helper]);
      if (!ref) return;
      const next = structuredClone(policy);
      next.auxiliary_models = { ...aux, [helper]: ref };
      if (await save(r, next, `${helper}: ${aux[helper] ?? "(modelo del agente)"} → ${ref}`)) Object.assign(policy, next);
    };

    const editMode = async (r, policy) => {
      const mode = await ui.dialog.select({ title: "Modo de enrutamiento", current: policy.mode, options: Object.entries(MODES).map(([m, d]) => ({ title: m, value: m, description: d })) });
      if (!mode || mode === policy.mode) return;
      const next = { ...structuredClone(policy), mode };
      const extra = mode === "enforce" ? "\nAntes, comprueba con `!agd models check` que todos los roles tengan un modelo disponible." : "";
      if (await save(r, next, `Modo: ${policy.mode} → ${mode}${extra}`)) Object.assign(policy, next);
    };

    const showEffective = async (policy) => {
      const agents = await listOrSync(ctx.data.location.agent);
      const lines = agents
        .filter((a) => policy.agents?.[a.id])
        .map((a) => `${a.id} → ${a.model ? formatModelRef(a.model) : "modelo de la sesión"}  (${policy.agents[a.id]})`);
      ui.dialog.set?.({ size: "large" });
      await ui.dialog.alert({ title: `Modelo efectivo por agente (modo ${policy.mode})`, message: lines.join("\n") || "Ningún agente gobernado está cargado." });
    };

    const open = async () => {
      const r = root();
      if (!r) {
        ui.toast.show({ variant: "error", title: "AGD", message: "Este directorio no es un proyecto gobernado (agd init)." });
        return;
      }
      const policy = read(r);
      for (;;) {
        const roles = Object.entries(policy.roles ?? {}).map(([role, def]) => {
          const agents = Object.entries(policy.agents ?? {}).filter(([, x]) => x === role).map(([a]) => a);
          const shown = agents.length > 2 ? `${agents.slice(0, 2).join(", ")} +${agents.length - 2}` : agents.join(", ");
          const profile = activeProfile(policy);
          if (profile && policy.catalog?.[role]) {
            const { chain } = profileChain(policy, role, profile);
            return { title: role, value: { type: "role", role }, category: category(agents), description: `${chain[0] ?? "(sin modelo)"} · fallback ${chain.length - 1}`, footer: shown };
          }
          return { title: role, value: { type: "role", role }, category: category(agents), description: `${def.models?.[0] ?? "(sin modelo)"}${def.models?.length > 1 ? ` · +${def.models.length - 1} alt.` : ""}`, footer: shown };
        });
        const profileOption = activeProfile(policy)
          ? [{ title: `Perfil activo: ${activeProfile(policy)}`, value: { type: "profile" }, category: "Acciones", description: policy.profiles[activeProfile(policy)]?.description ?? "" }]
          : [];
        const choice = await ui.dialog.select({
          title: `AGD · Modelos por rol (modo ${policy.mode ?? "correct"})`,
          placeholder: "Elige un rol, o una acción…",
          options: [
            ...roles,
            ...profileOption,
            { title: "Asignar un agente a un rol…", value: { type: "agent" }, category: "Acciones" },
            { title: "Ver el modelo efectivo de cada agente", value: { type: "effective" }, category: "Acciones" },
            { title: "Modelos auxiliares (títulos y resúmenes)", value: { type: "aux" }, category: "Acciones" },
            { title: `Modo de enrutamiento: ${policy.mode}`, value: { type: "mode" }, category: "Acciones", description: MODES[policy.mode] },
          ],
        });
        if (!choice) return;
        if (choice.type === "role") await editRole(r, policy, choice.role);
        else if (choice.type === "profile") await editProfile(r, policy);
        else if (choice.type === "agent") await assignAgent(r, policy);
        else if (choice.type === "aux") await editAux(r, policy);
        else if (choice.type === "mode") await editMode(r, policy);
        else if (choice.type === "effective") await showEffective(policy);
      }
    };

    void setupSidebar(ctx, root).catch(() => {});

    // mode "global" + bind:false: reachable from the command palette and slash completion (same as OpenCode's
    // own palette commands); without it the layer only exists in the base input mode.
    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "agd.models",
          title: "AGD: modelos por rol (Gentle AI y BMAD)",
          description: "Configura .engineering/models.json: modelo de cada rol, rol de cada agente, modo y auxiliares",
          group: "AGD",
          bind: false,
          palette: true,
          slash: { name: "modelos", aliases: ["agd-models"] },
          run: () => {
            void open().catch((error) => ui.toast.show({ variant: "error", title: "AGD · modelos", message: String(error?.message ?? error) }));
          },
        },
      ],
    }));
  },
};
