// AGD guard — OpenCode V2 plugin. MANAGED BY agd: changes are overwritten by "agd upgrade".
//
// 1. Model routing: assigns each governed agent the model of its role (.engineering/models.json),
//    corrects `model` overrides passed to the `subagent` tool (and appends the work order of the approved
//    change request to its `prompt`, see `agd plan`), records every model request in
//    .engineering/local/routing.jsonl and, in "enforce" mode, blocks agents running on the wrong model.
// 2. Governance: the baseline (docs/) may be edited by any agent while a human keeps a design window open
//    (`agd change design <CR>`; each file an agent edits is recorded for that CR; approval also takes files edited by a human), otherwise only by design agents
//    (agd-analyst, agd-architect and the BMAD skills they run); other agents are denied edits and shell writes
//    there. Human-only paths (approvals, governance config, gates, the window state) are denied to every agent.
//
// 3. Mandatory preflight: implementation agents cannot edit files until `agd preflight` ran in their root
//    session (subagents inherit their parent's preflight).
// 4. Executable architecture rules (docs/architecture/rules.json): edits that add forbidden imports are blocked.
// 5. Usage: tokens and cost of every model step, with its agent, role and model, in .engineering/local/usage.jsonl.
// 6. Subscription limits: the 5-hour and weekly windows that Claude and ChatGPT report in their responses,
//    kept per user in <state>/agd/limits.json (no credentials read, no extra requests).
// 7. Fallback: role chains (profiles in models.json) end in OpenCode Go; agents start on the first link with
//    quota left, and on a quota error the session moves to the next available model and retries at once.
//
// Verified against @opencode/cli 2.2.5 hooks: agent.transform, tool "execute.before"/"execute.after",
// session "context" / "model.request" / "retry" / "http.response", session.switchModel, permission
// "evaluate", session.get (parentID), event.subscribe.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_GOVERNANCE, DEFAULT_MODELS, PATHS, loadGovernance, loadModels } from "../../.engineering/agd/lib/config.mjs";
import { discoverAgentIds } from "../../.engineering/agd/lib/agents.mjs";
import { checkContent, formatViolation, languageOf, loadRules } from "../../.engineering/agd/lib/archrules.mjs";
import { matchAny } from "../../.engineering/agd/lib/glob.mjs";
import { activeChange, designWindow, recordDesignEdit } from "../../.engineering/agd/lib/changes.mjs";
import {
  agentRule,
  changeIsApproved,
  classifyRoute,
  evaluateEdit,
  evaluateShell,
  formatModelRef,
  isDesignAgent,
  isEditAction,
  isShellAction,
  modelMatches,
  parseModelRef,
  runsPreflight,
  shouldBlock,
} from "../../.engineering/agd/lib/policy.mjs";
import { WORK_ORDER_MARKER, workOrderBlock } from "../../.engineering/agd/lib/plan.mjs";
import { usageEntry } from "../../.engineering/agd/lib/usage.mjs";
import { cooldownUntil, parseLimitHeaders, parseRateLimitFrame, providerStatus, readLimits, recordCooldown, recordLimits } from "../../.engineering/agd/lib/limits.mjs";
import { chainFor, fallbackSettings, nextAvailable, pickAvailable } from "../../.engineering/agd/lib/profiles.mjs";
import { cachedReader, findProjectRoot, nowIso, relPath } from "../../.engineering/agd/lib/util.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export default {
  id: "agd-guard",
  async setup(ctx) {
    const root = findProjectRoot(ctx.location?.directory) ?? findProjectRoot(HERE);
    if (!root) return; // not a governed project: stay inert

    const governanceFile = path.join(root, PATHS.governance);
    const modelsFile = path.join(root, PATHS.models);
    const readGov = cachedReader(() => loadGovernance(root));
    const readModels = cachedReader(() => loadModels(root));

    const log = (file, entry) => {
      try {
        mkdirSync(path.join(root, PATHS.local), { recursive: true });
        appendFileSync(path.join(root, file), JSON.stringify({ ts: nowIso(), ...entry }) + "\n");
      } catch {
        // auditing must never break the session
      }
    };
    const gov = () => {
      try {
        return readGov(governanceFile) ?? DEFAULT_GOVERNANCE;
      } catch (error) {
        log(PATHS.governanceLog, { event: "guard.error", message: `governance.json unreadable, using safe defaults: ${error.message}` });
        return DEFAULT_GOVERNANCE; // fail closed with the default protections
      }
    };
    const models = () => {
      try {
        return readModels(modelsFile) ?? DEFAULT_MODELS;
      } catch (error) {
        log(PATHS.routingLog, { event: "guard.error", message: `models.json unreadable: ${error.message}` });
        return { ...DEFAULT_MODELS, mode: "observe" };
      }
    };
    const toRef = (str) => {
      const p = parseModelRef(str);
      return p ? { id: p.id, providerID: p.providerID, ...(p.variant ? { variant: p.variant } : {}) } : null;
    };
    const cr = () => activeChange(root)?.id ?? null;
    // A provider is skipped while a quota error paused it or one of its usage windows is (nearly) full.
    const availability = (m) => {
      const data = readLimits();
      const threshold = fallbackSettings(m).exhausted_at;
      return (provider) => providerStatus(data, provider, { threshold }).available;
    };
    const registrations = [];

    // --- 1a. Assign role models to agents in memory (never rewrites Gentle AI's files) -------------
    registrations.push(
      await ctx.agent.transform((editor) => {
        const m = models();
        if (m.mode === "observe") return;
        const known = discoverAgentIds(root);
        const applied = [];
        const missing = [];
        const available = availability(m);
        for (const [agent, role] of Object.entries(m.agents ?? {})) {
          // The first link of the role's chain whose provider has quota left (the preferred model normally).
          const preferred = toRef(pickAvailable(m.roles?.[role]?.models ?? [], available));
          if (!preferred) continue;
          // Transforms run before configured agents are merged and `update` on an unknown id creates
          // an agent, so only touch built-ins and agents defined in OpenCode's config files.
          if (!editor.get(agent) && !known.has(agent)) {
            missing.push(agent);
            continue;
          }
          editor.update(agent, (a) => {
            a.model = preferred;
          });
          applied.push(`${agent}=${formatModelRef(preferred)}`);
        }
        // Built-in helpers (title, summary, …) otherwise run on the primary agent's model,
        // which spends scarce quota (e.g. Opus) on naming sessions.
        for (const [agent, ref] of Object.entries(m.auxiliary_models ?? {})) {
          const model = toRef(ref);
          if (!model || !editor.get(agent)) continue;
          editor.update(agent, (a) => {
            a.model = model;
          });
          applied.push(`${agent}=${formatModelRef(model)}`);
        }
        log(PATHS.routingLog, { event: "policy.applied", mode: m.mode, applied, missing });
      }),
    );

    // --- 1b. Correct explicit model overrides on delegation ------------------------------------------
    registrations.push(
      await ctx.tool.hook("execute.before", (call) => {
        if (call.tool !== "subagent" || !call.input || typeof call.input !== "object") return;
        const m = models();
        if (m.mode === "observe") return;
        const rule = agentRule(m, call.input.agent);
        if (!rule || !rule.models.length) return;
        const requested = call.input.model ? toRef(call.input.model) : null;
        const available = availability(m);
        if (requested && available(requested.providerID) && rule.models.some((ref) => modelMatches(requested, ref))) return;
        const preferred = pickAvailable(rule.models, available);
        call.input.model = preferred;
        log(PATHS.routingLog, {
          event: "subagent.corrected",
          parent: call.agent,
          agent: call.input.agent,
          role: rule.role,
          requested: requested ? formatModelRef(requested) : null,
          model: preferred,
          session: call.sessionID,
        });
      }),
    );

    // --- 1b'. Work order: the approved change request travels with every delegation --------------------
    // The delegating model may paraphrase; this block is rendered by `agd plan` from the change request and
    // the baseline. Appended once to the `prompt` of the subagent tool; a failure here never blocks the call.
    registrations.push(
      await ctx.tool.hook("execute.before", (call) => {
        if (call.tool !== "subagent" || !call.input || typeof call.input !== "object") return;
        try {
          const g = gov();
          if (g.runtime?.inject_work_order === false) return;
          const prompt = call.input.prompt;
          if (typeof prompt !== "string" || prompt.includes(WORK_ORDER_MARKER)) return;
          const block = workOrderBlock(root, g);
          call.input.prompt = `${prompt.trimEnd()}\n\n${block.text}\n`;
          log(PATHS.governanceLog, { event: "work_order.injected", mode: block.mode, cr: block.cr, truncated: block.truncated, parent: call.agent ?? null, agent: call.input.agent ?? null, session: call.sessionID });
        } catch (error) {
          log(PATHS.governanceLog, { event: "guard.error", message: `work order not appended to the delegation: ${error?.message ?? error}` });
        }
      }),
    );

    // --- 1c. Enforce before the agent loop calls the model -------------------------------------------
    registrations.push(
      await ctx.session.hook("context", (call) => {
        const m = models();
        const route = classifyRoute(m, { agent: call.agent, model: call.model, kind: "primary" });
        if (!shouldBlock(m, route)) return;
        const actual = formatModelRef(call.model);
        log(PATHS.routingLog, { event: "model.request", kind: "primary", agent: call.agent, role: route.role, model: actual, expected: route.expected, status: route.status, blocked: true, mode: m.mode, session: call.sessionID, cr: cr() });
        throw new Error(
          `AGD_MODEL_POLICY_VIOLATION: agent "${call.agent}" (role ${route.role ?? "unmapped"}) must run on ${route.expected.join(" | ") || "a mapped model"}, ` +
            `but OpenCode selected ${actual}. Select an allowed model or ask a human to update ${PATHS.models}.`,
        );
      }),
    );

    // --- 1d. Audit every model request (including title/compaction) ----------------------------------
    const lastRoute = new Map(); // sessionID → { agent, role, model } of its latest request, for usage
    registrations.push(
      await ctx.session.hook("model.request", (call) => {
        const m = models();
        const route = classifyRoute(m, { agent: call.agent, model: call.model, kind: call.kind });
        if (call.kind === "primary" || !lastRoute.has(call.sessionID)) lastRoute.set(call.sessionID, { agent: call.agent, role: route.role, model: formatModelRef(call.model) });
        log(PATHS.routingLog, {
          event: "model.request",
          kind: call.kind,
          agent: call.agent,
          role: route.role,
          model: formatModelRef(call.model),
          expected: route.expected,
          status: route.status,
          blocked: false,
          mode: m.mode,
          session: call.sessionID,
          cr: cr(),
        });
      }),
    );

    // --- 1e. Token and cost usage per step (session.step.ended carries tokens and cost) -------------
    let usageEvents = null;
    try {
      usageEvents = ctx.event?.subscribe?.({ types: ["session.step.ended", "session.step.failed"] })?.[Symbol.asyncIterator]?.() ?? null;
    } catch {
      usageEvents = null;
    }
    if (usageEvents) {
      void (async () => {
        try {
          for (;;) {
            const { value: e, done } = await usageEvents.next();
            if (done) return;
            if (e?.data?.tokens) log(PATHS.usageLog, usageEntry(e.data, lastRoute.get(e.data.sessionID)));
          }
        } catch {
          // the subscription ends when OpenCode stops or the plugin reloads
        }
      })();
      registrations.push({ dispose: () => usageEvents.return?.() });
    }

    // --- 1f. Subscription limits (5-hour and weekly windows), read from the providers' responses -------
    const limitsLog = (providerID, parsed) => {
      try {
        recordLimits(providerID, parsed);
      } catch {
        // never break the session for a dashboard
      }
    };
    for (const [name, handler] of [
      ["http.response", (call) => limitsLog(call.model?.providerID ?? "?", parseLimitHeaders(call.response?.headers))],
      ["experimental.ws.receive", (call) => limitsLog(call.model?.providerID ?? "?", parseRateLimitFrame(call.frame))],
    ]) {
      try {
        registrations.push(await ctx.session.hook(name, handler));
      } catch {
        // hook not offered by this OpenCode version
      }
    }

    // --- 1g. Fallback: when a provider runs out of quota, continue on the next link of the chain --------
    // OpenCode reports quota and rate-limit failures to the "retry" hook (type provider.quota, status 429,
    // retryAfterMs). The provider is paused, the session switches to the next available model of the
    // agent's chain (Claude → GPT → OpenCode Go by default) and the same request is retried at once.
    try {
      registrations.push(
        await ctx.session.hook("retry", async (call) => {
          const e = call.error ?? {};
          const quota = /quota|rate/i.test(e.type ?? "") || e.status === 429 || /usage limit|rate.?limit|quota|too many requests/i.test(e.message ?? "");
          if (!quota) return;
          const m = models();
          const provider = call.model?.providerID;
          try {
            recordCooldown(provider, cooldownUntil(readLimits(), provider, e.retryAfterMs), e.message || e.type);
          } catch {
            // the pause is an optimisation; the switch below still happens
          }
          if (m.mode === "observe") return;
          const { role, chain } = chainFor(m, call.agent);
          const next = nextAvailable(chain, (ref) => modelMatches(call.model, ref), availability(m));
          if (!next) return;
          try {
            await ctx.session.switchModel({ sessionID: call.sessionID, model: toRef(next) });
          } catch (error) {
            log(PATHS.routingLog, { event: "fallback.failed", agent: call.agent, role, from: formatModelRef(call.model), to: next, message: String(error?.message ?? error), session: call.sessionID });
            return;
          }
          call.decision = { retry: true, delay: 0 };
          log(PATHS.routingLog, { event: "fallback", agent: call.agent, role, from: formatModelRef(call.model), to: next, reason: e.message || e.type, session: call.sessionID, cr: cr() });
        }),
      );
    } catch {
      // hook not offered by this OpenCode version
    }

    // --- Preflight tracking (per root session, persisted so restarts keep it) -------------------------
    const preflightFile = path.join(root, PATHS.local, "preflight.json");
    const parents = new Map();
    const rootSession = async (sessionID) => {
      let sid = sessionID;
      for (let depth = 0; sid && depth < 10; depth++) {
        if (!parents.has(sid)) {
          let parent = null;
          try {
            parent = (await ctx.session.get({ sessionID: sid }))?.parentID ?? null;
          } catch {
            parent = null;
          }
          parents.set(sid, parent);
        }
        const parent = parents.get(sid);
        if (!parent) return sid;
        sid = parent;
      }
      return sid;
    };
    const readPreflight = () => {
      try {
        return JSON.parse(readFileSync(preflightFile, "utf8"));
      } catch {
        return { sessions: {} };
      }
    };
    const preflightDone = (sid, g) => {
      const entry = readPreflight().sessions?.[sid];
      if (!entry) return false;
      const ttl = (g.runtime?.preflight_ttl_hours ?? 12) * 3600e3;
      return Date.now() - Date.parse(entry.at) < ttl;
    };
    registrations.push(
      await ctx.tool.hook("execute.after", async (call) => {
        if (call.tool !== "shell" || call.status !== "completed") return;
        const command = typeof call.input === "object" ? call.input?.command : null;
        if (!command || !runsPreflight(command)) return;
        const sid = await rootSession(call.sessionID);
        const data = readPreflight();
        data.sessions = { ...(data.sessions ?? {}), [sid]: { at: nowIso(), agent: call.agent, command: command.slice(0, 300) } };
        try {
          mkdirSync(path.join(root, PATHS.local), { recursive: true });
          writeFileSync(preflightFile, JSON.stringify(data, null, 2));
        } catch {
          // best effort
        }
        log(PATHS.governanceLog, { event: "preflight", agent: call.agent, session: sid });
      }),
    );

    // --- Executable architecture rules: block the edit before it happens -----------------------------
    registrations.push(
      await ctx.tool.hook("execute.before", (call) => {
        if (!["write", "edit"].includes(call.tool) || !call.input || typeof call.input !== "object") return;
        const g = gov();
        if (g.runtime?.enforce_architecture_rules === false) return;
        const rel = relPath(root, String(call.input.path ?? call.input.filePath ?? ""));
        if (!rel || !languageOf(rel)) return;
        let doc;
        try {
          doc = loadRules(root, g);
        } catch {
          return;
        }
        if (!doc.rules.length) return;
        let content = null;
        if (call.tool === "write") content = String(call.input.content ?? "");
        else {
          try {
            const current = readFileSync(path.join(root, rel), "utf8");
            const { oldString, newString, replaceAll } = call.input;
            content = replaceAll ? current.split(oldString).join(newString) : current.replace(oldString, () => newString);
          } catch {
            return;
          }
        }
        const violations = checkContent(root, doc, rel, content);
        if (!violations.length) return;
        log(PATHS.governanceLog, { event: "denied", code: "AGD_ARCHITECTURE_VIOLATION", agent: call.agent, tool: call.tool, file: rel, rules: violations.map((v) => v.rule), session: call.sessionID });
        throw new Error(
          `AGD_ARCHITECTURE_VIOLATION: this edit breaks the approved architecture:\n` +
            violations.map((v) => `- ${formatViolation(v)}`).join("\n") +
            `\nRespect the architecture (use the port/interface it defines). If the design itself must change, stop, create the change request ("agd change new …") and ask the user to type "!agd change design CR-XXXX".`,
        );
      }),
    );

    // --- 2. Governance over file edits and shell commands --------------------------------------------
    registrations.push(
      await ctx.permission.hook("evaluate", async (request) => {
        if (request.effect === "deny") return;
        const g = gov();
        const active = activeChange(root);
        const window = designWindow(root);
        const state = { agent: request.agent, activeChange: active, activeChangeApproved: active ? changeIsApproved(root, g, active.id) : false, designWindow: window };
        let decision = null;
        const designEdits = [];
        if (isEditAction(request.action)) {
          for (const resource of request.resources ?? []) {
            const rel = relPath(root, resource);
            const d = evaluateEdit(g, rel, state);
            if (window && rel !== null && d.effect !== "deny" && matchAny(rel, g.normative_paths)) designEdits.push(rel);
            if (d.effect === "deny") {
              decision = d;
              break;
            }
            // Mandatory preflight: implementation agents read the baseline before touching files.
            if (rel !== null && g.runtime?.require_preflight !== false && !isDesignAgent(g, request.agent) && !matchAny(rel, g.runtime?.preflight_exempt_paths ?? [])) {
              const sid = await rootSession(request.sessionID);
              if (!preflightDone(sid, g)) {
                decision = {
                  code: "AGD_PREFLIGHT_REQUIRED",
                  message:
                    `AGD: no preflight in this session. Before editing, consult the approved baseline: ` +
                    `node ${PATHS.vendoredCli} preflight "<the task in one sentence>" --paths <files you will touch> ` +
                    `(skill engineering-preflight), read the governing items with "agd context", then retry.`,
                };
                break;
              }
            }
          }
        } else if (isShellAction(request.action)) {
          const d = evaluateShell(g, (request.resources ?? []).join(" && "), state);
          if (d.effect === "deny") decision = d;
        }
        if (!decision) {
          // Allowed baseline edits inside the design window belong to its CR: approval accepts exactly these.
          for (const rel of designEdits) {
            try {
              recordDesignEdit(root, rel);
              log(PATHS.governanceLog, { event: "design.edit", cr: window.cr, file: rel, agent: request.agent ?? null, session: request.sessionID });
            } catch (error) {
              log(PATHS.governanceLog, { event: "guard.error", message: `design window not updated for ${rel}: ${error.message}` });
            }
          }
          return;
        }
        request.effect = "deny";
        request.message = decision.message;
        log(PATHS.governanceLog, { event: "denied", code: decision.code, agent: request.agent ?? null, action: request.action, resources: request.resources, session: request.sessionID });
      }),
    );

    return async () => {
      await Promise.all(registrations.map((r) => r?.dispose?.()));
    };
  },
};
