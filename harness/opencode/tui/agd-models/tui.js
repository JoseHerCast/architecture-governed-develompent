// AGD · model policy from the OpenCode TUI (/modelos, also in the command palette).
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
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const MODELS_FILE = ".engineering/models.json";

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

const DESIGN_AGENTS = ["agd-analyst", "agd-architect", "agd-reviewer"];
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

    const editRole = async (r, policy, role) => {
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
          return { title: role, value: { type: "role", role }, category: category(agents), description: `${def.models?.[0] ?? "(sin modelo)"}${def.models?.length > 1 ? ` · +${def.models.length - 1} alt.` : ""}`, footer: shown };
        });
        const choice = await ui.dialog.select({
          title: `AGD · Modelos por rol (modo ${policy.mode ?? "correct"})`,
          placeholder: "Elige un rol, o una acción…",
          options: [
            ...roles,
            { title: "Asignar un agente a un rol…", value: { type: "agent" }, category: "Acciones" },
            { title: "Ver el modelo efectivo de cada agente", value: { type: "effective" }, category: "Acciones" },
            { title: "Modelos auxiliares (títulos y resúmenes)", value: { type: "aux" }, category: "Acciones" },
            { title: `Modo de enrutamiento: ${policy.mode}`, value: { type: "mode" }, category: "Acciones", description: MODES[policy.mode] },
          ],
        });
        if (!choice) return;
        if (choice.type === "role") await editRole(r, policy, choice.role);
        else if (choice.type === "agent") await assignAgent(r, policy);
        else if (choice.type === "aux") await editAux(r, policy);
        else if (choice.type === "mode") await editMode(r, policy);
        else if (choice.type === "effective") await showEffective(policy);
      }
    };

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
