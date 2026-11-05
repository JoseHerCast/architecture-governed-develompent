// AGD guard — OpenCode V2 plugin. MANAGED BY agd: changes are overwritten by "agd upgrade".
//
// 1. Model routing: assigns each governed agent the model of its role (.engineering/models.json),
//    corrects `model` overrides passed to the `subagent` tool, records every model request in
//    .engineering/local/routing.jsonl and, in "enforce" mode, blocks agents running on the wrong model.
// 2. Governance: the baseline (docs/) may be edited only by design agents (agd-analyst, agd-architect and
//    the BMAD skills they run); implementation agents (Gentle AI ODD) are denied edits and shell writes there.
//    Human-only paths (approvals, governance config, gates) are denied to every agent.
//
// Verified against @opencode/cli 2.2.5 hooks: agent.transform, tool "execute.before",
// session "context" / "model.request", permission "evaluate".
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_GOVERNANCE, DEFAULT_MODELS, PATHS, loadGovernance, loadModels } from "../../.engineering/agd/lib/config.mjs";
import { discoverAgentIds } from "../../.engineering/agd/lib/agents.mjs";
import { activeChange } from "../../.engineering/agd/lib/changes.mjs";
import {
  agentRule,
  changeIsApproved,
  classifyRoute,
  evaluateEdit,
  evaluateShell,
  formatModelRef,
  isEditAction,
  isShellAction,
  modelMatches,
  parseModelRef,
  shouldBlock,
} from "../../.engineering/agd/lib/policy.mjs";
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
    const registrations = [];

    // --- 1a. Assign role models to agents in memory (never rewrites Gentle AI's files) -------------
    registrations.push(
      await ctx.agent.transform((editor) => {
        const m = models();
        if (m.mode === "observe") return;
        const known = discoverAgentIds(root);
        const applied = [];
        const missing = [];
        for (const [agent, role] of Object.entries(m.agents ?? {})) {
          const preferred = toRef(m.roles?.[role]?.models?.[0]);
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
        if (requested && rule.models.some((ref) => modelMatches(requested, ref))) return;
        const preferred = rule.models[0];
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
    registrations.push(
      await ctx.session.hook("model.request", (call) => {
        const m = models();
        const route = classifyRoute(m, { agent: call.agent, model: call.model, kind: call.kind });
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

    // --- 2. Governance over file edits and shell commands --------------------------------------------
    registrations.push(
      await ctx.permission.hook("evaluate", (request) => {
        if (request.effect === "deny") return;
        const g = gov();
        const active = activeChange(root);
        const state = { agent: request.agent, activeChange: active, activeChangeApproved: active ? changeIsApproved(root, g, active.id) : false };
        let decision = null;
        if (isEditAction(request.action)) {
          for (const resource of request.resources ?? []) {
            const d = evaluateEdit(g, relPath(root, resource), state);
            if (d.effect === "deny") {
              decision = d;
              break;
            }
          }
        } else if (isShellAction(request.action)) {
          const d = evaluateShell(g, (request.resources ?? []).join(" && "), state);
          if (d.effect === "deny") decision = d;
        }
        if (!decision) return;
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
