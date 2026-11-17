// Model profiles and fallback chains.
//
// models.json can describe, per role, equivalent models from each provider family (`catalog`) and several
// `profiles` that choose which family serves each role first. The active profile turns into ordinary
// `roles[role].models` chains, so everything that reads roles (agent assignment, subagent correction,
// enforce, reports) works unchanged:
//
//   chain = models of the primary family → the other families in `fallback.order` → the cushion (OpenCode Go)
//
// The last link is always a model of the cushion family, so a session never stops because Claude or GPT ran
// out of quota. When the primary family is the cushion itself, its first model leads and its other models
// close the chain (add at least two Go models to keep the cushion at the end).

export const DEFAULT_FAMILIES = { claude: ["claude-agent", "anthropic"], gpt: ["openai"], go: ["opencode-go"] };
export const DEFAULT_FALLBACK = { order: ["claude", "gpt", "go"], cushion: "go", exhausted_at: 0.98 };
export const FAMILY_LABELS = { claude: "Claude", gpt: "GPT", go: "OpenCode Go" };

function providerOf(ref) {
  return typeof ref === "string" && ref.includes("/") ? ref.slice(0, ref.indexOf("/")) : null;
}

export function familyOf(ref, families = DEFAULT_FAMILIES) {
  const provider = providerOf(ref);
  for (const [family, providers] of Object.entries(families)) if (providers.includes(provider)) return family;
  return null;
}

export function hasProfiles(models) {
  return Boolean(models?.profiles && models?.catalog && Object.keys(models.profiles).length);
}

export function fallbackSettings(models) {
  return { ...DEFAULT_FALLBACK, ...(models?.fallback ?? {}) };
}

/** The ordered fallback chain of one role when `primary` is its first family. */
export function buildChain(catalogEntry = {}, primary, fallback = DEFAULT_FALLBACK) {
  const list = (f) => (Array.isArray(catalogEntry[f]) ? catalogEntry[f] : catalogEntry[f] ? [catalogEntry[f]] : []);
  const { order, cushion } = { ...DEFAULT_FALLBACK, ...fallback };
  const others = order.filter((f) => f !== primary && f !== cushion);
  const chain =
    primary === cushion
      ? [...list(cushion).slice(0, 1), ...others.flatMap(list), ...list(cushion).slice(1)]
      : [...list(primary), ...others.flatMap(list), ...list(cushion)];
  return [...new Set(chain)];
}

export function primaryFamily(profile, role) {
  return profile?.primary?.[role] ?? profile?.primary?.["*"] ?? null;
}

export function activeProfileName(models) {
  if (!hasProfiles(models)) return null;
  return models.profile && models.profiles[models.profile] ? models.profile : Object.keys(models.profiles)[0];
}

/** Turn the active profile into roles[role].models chains. Models without profiles are returned unchanged. */
export function resolveProfile(models) {
  if (!hasProfiles(models)) return models;
  const name = activeProfileName(models);
  const profile = models.profiles[name];
  const fallback = fallbackSettings(models);
  const roles = { ...(models.roles ?? {}) };
  for (const [role, entry] of Object.entries(models.catalog)) {
    const primary = primaryFamily(profile, role) ?? fallback.order[0];
    const chain = buildChain(entry, primary, fallback);
    if (chain.length) roles[role] = { ...(roles[role] ?? {}), models: chain, primary_family: primary };
  }
  return { ...models, roles, active_profile: name };
}

/** Problems with the profile setup: [{ level: "error" | "warn", message }]. */
export function checkProfiles(models) {
  const out = [];
  if (!hasProfiles(models)) return out;
  const families = models.families ?? DEFAULT_FAMILIES;
  const fallback = fallbackSettings(models);
  if (models.profile && !models.profiles[models.profile]) out.push({ level: "error", message: `profile "${models.profile}" does not exist (${Object.keys(models.profiles).join(", ")})` });
  for (const [role, entry] of Object.entries(models.catalog)) {
    for (const [family, refs] of Object.entries(entry)) {
      for (const ref of [refs].flat()) {
        const f = familyOf(ref, families);
        if (f !== family) out.push({ level: "error", message: `catalog.${role}.${family}: ${ref} belongs to ${f ?? "no known family"}` });
      }
    }
  }
  for (const [name, profile] of Object.entries(models.profiles)) {
    for (const role of Object.keys(models.catalog)) {
      const primary = primaryFamily(profile, role) ?? fallback.order[0];
      if (!models.catalog[role][primary]) out.push({ level: "warn", message: `profile ${name}: ${role} prefers ${primary}, but catalog.${role} has no ${primary} model` });
      const chain = buildChain(models.catalog[role], primary, fallback);
      if (!chain.length) out.push({ level: "error", message: `profile ${name}: ${role} has no models` });
      else if (familyOf(chain.at(-1), families) !== fallback.cushion) {
        out.push({ level: "warn", message: `profile ${name}: the last fallback of ${role} is ${chain.at(-1)}, not ${FAMILY_LABELS[fallback.cushion] ?? fallback.cushion}${primary === fallback.cushion ? ` (add a second ${fallback.cushion} model to catalog.${role})` : ""}` });
      }
    }
  }
  return out;
}

/** First model of the chain whose provider is available; the last link (the cushion) when none is. */
export function pickAvailable(chain, isAvailable) {
  for (const ref of chain) if (isAvailable(providerOf(ref))) return ref;
  return chain.at(-1) ?? null;
}

/**
 * The model to switch to when the current one failed: the first available link that is not the current
 * model (`isCurrent(ref)`); the cushion when nothing else is available; null when only the current is left.
 */
export function nextAvailable(chain, isCurrent, isAvailable) {
  const rest = chain.filter((ref) => !isCurrent(ref));
  for (const ref of rest) if (isAvailable(providerOf(ref))) return ref;
  const last = chain.at(-1);
  return last && !isCurrent(last) ? last : null;
}

/**
 * The role of an agent. While a design window is open (`ctx.designWindow`), a governed agent listed in the
 * optional `design_window_role` map ({ "agd": "architecture" }) takes that role, provided the role exists.
 * `usual` is the role from `agents`, whatever the window.
 */
export function agentRole(models, agent, ctx = {}) {
  const usual = models?.agents?.[agent] ?? null;
  const design = usual && ctx.designWindow?.cr ? models.design_window_role?.[agent] : null;
  const role = design && models.roles?.[design] ? design : usual;
  return { role, usual, design: role !== usual };
}

/** The chain for an agent: its role's, or the `fallback.default_role` chain for agents without a role. */
export function chainFor(models, agent, ctx = {}) {
  const role = agentRole(models, agent, ctx).role ?? fallbackSettings(models).default_role ?? null;
  return { role, chain: (role && models.roles?.[role]?.models) || [] };
}

/** Add profile sections to an existing policy, deriving the catalog from its current role models. */
export function seedProfiles(models, template) {
  if (hasProfiles(models)) return { models, added: false };
  const families = models.families ?? template.families ?? DEFAULT_FAMILIES;
  const catalog = {};
  for (const [role, def] of Object.entries(models.roles ?? {})) {
    const entry = {};
    for (const ref of def.models ?? []) {
      const f = familyOf(ref, families);
      if (f) (entry[f] ??= []).push(ref);
    }
    for (const [f, refs] of Object.entries(template.catalog?.[role] ?? {})) if (!entry[f]) entry[f] = [...refs];
    if (Object.keys(entry).length) catalog[role] = entry;
  }
  const next = {
    ...models,
    profile: template.profile,
    fallback: { ...(template.fallback ?? DEFAULT_FALLBACK) },
    families: { ...families },
    catalog,
    profiles: structuredClone(template.profiles),
  };
  return { models: next, added: true };
}
