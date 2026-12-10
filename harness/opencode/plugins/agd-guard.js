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
//    Human-only agd commands are denied too, except an agent close (`change close <CR> --by agent`) whose
//    criteria are all met and each one replayed (change_control.agent_close); that CR's files are then kept.
//
//    Around every agent shell call the protected trees are snapshotted: what the command changed there is
//    restored (inside a design window, baseline changes are recorded for its CR instead).
// 3. Mandatory preflight: implementation agents cannot edit files until a real `agd preflight` (not --help,
//    not an empty request) ran in their root session (subagents inherit their parent's preflight).
// 4. Executable architecture rules (docs/architecture/rules.json): edits that add forbidden imports are blocked.
// 5. Usage: tokens and cost of every model step, with its agent, role and model, in .engineering/local/usage.jsonl.
//    Every log line carries the checked-out branch and the change request it names (`branch`, `cr`), so
//    `agd change close` can write that change request's metrics.json from this machine's lines.
// 6. Subscription limits: the 5-hour and weekly windows that Claude and ChatGPT report in their responses,
//    kept per user in <state>/agd/limits.json (no credentials read, no extra requests).
// 7. Fallback: role chains (profiles in models.json) end in OpenCode Go; agents start on the first link with
//    quota left, and on a quota error the session moves to the next available model and retries at once.
// 8. Pending decisions: the agd agent's sessions start with the decisions waiting for the human
//    (`agd metrics --pending`), added to its system prompt. Computed in a child process once per HEAD commit and
//    day (runtime.session_decisions_budget_ms), cached in .engineering/local/; nothing is added when nothing waits.
// 9. Escalation on lack of progress: after `escalation.after_failures` failing verification runs in a row in one
//    session (models.json), the session moves to the next model of its chain it has not stalled on; with none
//    left, the agent is told to stop and report to the human (result.metadata.exit of the shell call).
//
// Verified against @opencode/cli 2.2.5 hooks: agent.transform, tool "execute.before"/"execute.after",
// session "context" / "model.request" / "retry" / "http.response", session.switchModel, permission
// "evaluate", session.get (parentID), event.subscribe.
import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_GOVERNANCE, DEFAULT_MODELS, PATHS, isNormativePath, loadGovernance, loadModels } from "../../.engineering/agd/lib/config.mjs";
import { discoverAgentIds } from "../../.engineering/agd/lib/agents.mjs";
import { checkContent, formatViolation, languageOf, loadRules } from "../../.engineering/agd/lib/archrules.mjs";
import { git } from "../../.engineering/agd/lib/git.mjs";
import { matchAny } from "../../.engineering/agd/lib/glob.mjs";
import { activeChange, changeCriteria, designWindow, findChange, recordDesignEdit } from "../../.engineering/agd/lib/changes.mjs";
import {
  agentRule,
  changeIsApproved,
  changedProtected,
  classifyRoute,
  committedAtHead,
  evaluateEdit,
  evaluateShell,
  formatModelRef,
  isDesignAgent,
  isEditAction,
  isShellAction,
  mayEditBaseline,
  modelMatches,
  PREFLIGHT_MIN_WORDS,
  parseModelRef,
  preflightDeclaration,
  restoreProtected,
  shouldBlock,
  snapshotProtected,
} from "../../.engineering/agd/lib/policy.mjs";
import { WORK_ORDER_MARKER, currentChange, workOrderBlock } from "../../.engineering/agd/lib/plan.mjs";
import { SESSION_DECISIONS_AGENT, sessionDecisionsKey } from "../../.engineering/agd/lib/report.mjs";
import { changeTrust, formatTrust } from "../../.engineering/agd/lib/trust.mjs";
import { attributionCache, usageEntry } from "../../.engineering/agd/lib/usage.mjs";
import { ciResultsOnlyGrew } from "../../.engineering/agd/lib/ci.mjs";
import { cooldownUntil, parseLimitHeaders, parseRateLimitFrame, providerStatus, readLimits, recordCooldown, recordLimits } from "../../.engineering/agd/lib/limits.mjs";
import { agentRole, chainFor, fallbackSettings, nextAvailable, pickAvailable } from "../../.engineering/agd/lib/profiles.mjs";
import { cachedReader, findProjectRoot, nowIso, relPath } from "../../.engineering/agd/lib/util.mjs";
import { createStallTracker, escalationNote, escalationSettings, escalationTarget, shellExitCode, verificationKind } from "../../.engineering/agd/lib/escalation.mjs";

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

    // Branch and change request of every log line: .git/HEAD read at most every 5 s (no git process per step).
    // governance.json is read directly, not through gov(): its error path logs, and logging reads this.
    const attr = attributionCache(root, () => {
      try {
        return readGov(governanceFile) ?? DEFAULT_GOVERNANCE;
      } catch {
        return DEFAULT_GOVERNANCE;
      }
    });
    // AGD_GUARD_QUIET=1 is set by agd for the OpenCode it spawns to read state ("agd models check|show",
    // "agd doctor --deep"): those reads must not append to the audit logs. Only logging is skipped;
    // every decision below is taken exactly as without it.
    const log = (file, entry) => {
      if (process.env.AGD_GUARD_QUIET === "1") return;
      try {
        mkdirSync(path.join(root, PATHS.local), { recursive: true });
        // An entry's own `cr` (the design window's, a denial's) wins over the branch's.
        appendFileSync(path.join(root, file), JSON.stringify({ ts: nowIso(), ...attr(), ...entry }) + "\n");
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
    const cr = () => attr().cr;
    // A provider is skipped while a quota error paused it or one of its usage windows is (nearly) full.
    const availability = (m) => {
      const data = readLimits();
      const threshold = fallbackSettings(m).exhausted_at;
      return (provider) => providerStatus(data, provider, { threshold }).available;
    };
    const registrations = [];

    // Design window and models: an agent with a `design_window_role` in models.json runs on that role while
    // a window is open. Models are assigned when agents load, so when the window opens or closes afterwards
    // the agents are reloaded at the next model call (never awaited: routing must not stall a request).
    let assignedWindow = null;
    const syncDesignWindow = (m, window) => {
      const now = window?.cr ?? null;
      if (now === assignedWindow || m.mode === "observe" || !Object.keys(m.design_window_role ?? {}).length) return;
      assignedWindow = now;
      Promise.resolve()
        .then(() => ctx.agent.reload?.())
        .catch((error) => log(PATHS.routingLog, { event: "guard.error", message: `agents not reloaded after the design window changed: ${error?.message ?? error}` }));
    };

    // --- 1a. Assign role models to agents in memory (never rewrites Gentle AI's files) -------------
    registrations.push(
      await ctx.agent.transform((editor) => {
        const m = models();
        if (m.mode === "observe") return;
        const known = discoverAgentIds(root);
        const applied = [];
        const missing = [];
        const available = availability(m);
        const window = designWindow(root);
        assignedWindow = window?.cr ?? null;
        for (const agent of Object.keys(m.agents ?? {})) {
          const { role } = agentRole(m, agent, { designWindow: window });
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
        log(PATHS.routingLog, { event: "policy.applied", mode: m.mode, applied, missing, ...(window ? { design_window: window.cr } : {}) });
      }),
    );

    // --- 1a'. Trust before parallelism: one subagent at a time where agents are not trusted yet ----------
    // Delegations in flight are tracked per parent session (execute.before adds, execute.after removes). When the
    // change request being implemented (the work order's selection) reaches a component below "parallel", a second
    // delegation while another one runs is denied. A host that never reports the end of a call cannot block the
    // session: entries expire after runtime.trust_gate_timeout_minutes. Any failure here allows the call.
    const inflight = new Map(); // parent sessionID → Map(call key → started at, ms)
    let anonymous = 0;
    registrations.push(
      await ctx.tool.hook("execute.before", (call) => {
        if (call.tool !== "subagent") return;
        let denial = null;
        try {
          const g = gov();
          const session = String(call.sessionID ?? "");
          const now = Date.now();
          const ttl = Number(g.runtime?.trust_gate_timeout_minutes ?? DEFAULT_GOVERNANCE.runtime.trust_gate_timeout_minutes) * 60e3;
          const running = inflight.get(session) ?? new Map();
          for (const [key, at] of running) {
            if (now - at < ttl) continue;
            running.delete(key);
            log(PATHS.governanceLog, { event: "delegation.expired", key, session, minutes: ttl / 60e3 });
          }
          if (g.runtime?.trust_gate !== false && running.size) {
            const cr = currentChange(root, g);
            const trust = cr ? changeTrust(root, g, cr) : null;
            if (trust?.blocking) denial = { cr: cr.id, row: trust.blocking, settings: trust.settings, lever: trust.lever };
          }
          if (!denial) {
            running.set(call.id === undefined || call.id === null ? `anonymous-${++anonymous}` : String(call.id), now);
            inflight.set(session, running);
          }
        } catch (error) {
          log(PATHS.governanceLog, { event: "guard.error", message: `trust gate not evaluated for the delegation (allowed): ${error?.message ?? error}` });
          return;
        }
        if (!denial) return;
        const { row, settings } = denial;
        log(PATHS.governanceLog, { event: "denied", code: "AGD_PARALLEL_NOT_TRUSTED", agent: call.agent ?? null, tool: call.tool, cr: denial.cr, component: row.component, level: row.level, trust: row.trust, session: call.sessionID });
        throw new Error(
          `AGD_PARALLEL_NOT_TRUSTED: ${denial.cr} reaches component "${row.component}", which is ${row.level} (trust ${formatTrust(row.trust)}, ${row.clean} of ${row.total} implemented change requests clean), ` +
            `and another subagent delegated from this session is still running. Parallel delegation needs trust >= ${settings.parallel_min} (trust.parallel_min) and a verification lever (${denial.lever ? "present" : "absent"}). ` +
            `Run the subagents one at a time: wait for the running one, then delegate this task. To raise trust: set a verification lever (verification.control_cli or ci.verification_command), ` +
            `turn recurring mistakes into rules (agd garden), and close change requests with every criterion met.`,
        );
      }),
    );
    registrations.push(
      await ctx.tool.hook("execute.after", (call) => {
        if (call.tool !== "subagent") return;
        try {
          const running = inflight.get(String(call.sessionID ?? ""));
          if (!running?.size) return;
          // Without a call id, the oldest delegation of the session is the one that ended (sequential use stays open).
          const key = call.id === undefined || call.id === null ? running.keys().next().value : String(call.id);
          running.delete(key);
        } catch (error) {
          log(PATHS.governanceLog, { event: "guard.error", message: `delegation end not recorded: ${error?.message ?? error}` });
        }
      }),
    );

    // --- 1b. Correct explicit model overrides on delegation ------------------------------------------
    registrations.push(
      await ctx.tool.hook("execute.before", (call) => {
        if (call.tool !== "subagent" || !call.input || typeof call.input !== "object") return;
        const m = models();
        if (m.mode === "observe") return;
        const rule = agentRule(m, call.input.agent, { designWindow: designWindow(root) });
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
        const window = designWindow(root);
        syncDesignWindow(m, window);
        const route = classifyRoute(m, { agent: call.agent, model: call.model, kind: "primary", designWindow: window });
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
        const route = classifyRoute(m, { agent: call.agent, model: call.model, kind: call.kind, designWindow: designWindow(root) });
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
            if (e?.data?.tokens) log(PATHS.usageLog, usageEntry(e.data, lastRoute.get(e.data.sessionID), nowIso(), attr()));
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
          const { role, chain } = chainFor(m, call.agent, { designWindow: designWindow(root) });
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

    // --- 1h. Pending decisions at the start of an agd session ------------------------------------------
    // `agd metrics --pending` reads the whole repository history (seconds on a large one), so it runs in a child
    // process, never on the event loop: started when the plugin loads, at most once per HEAD commit and day, killed
    // over runtime.session_decisions_budget_ms. Its lines are cached in .engineering/local/ and frozen per session,
    // so every request of a session carries the same text (the provider's prompt cache keeps working). A failure or
    // a timeout only means the session starts without them.
    const decisionsFile = path.join(root, PATHS.sessionDecisions);
    const decisionsEnabled = () => gov().runtime?.session_decisions !== false;
    let decisionsJob = null; // { key, promise of string[] | null }
    const pendingLines = () => {
      const key = sessionDecisionsKey(git(root, ["rev-parse", "--verify", "-q", "HEAD"], { allowFail: true }) || null, new Date());
      if (decisionsJob?.key === key) return decisionsJob.promise;
      let cached = null;
      try {
        const data = JSON.parse(readFileSync(decisionsFile, "utf8"));
        if (data?.key === key && Array.isArray(data.lines)) cached = data.lines.map(String);
      } catch {
        // no cache yet
      }
      const budget = Math.max(1, Number(gov().runtime?.session_decisions_budget_ms ?? 10000) || 10000);
      const promise = cached
        ? Promise.resolve(cached)
        : new Promise((resolve) => {
            const child = execFile(
              "node",
              [path.join(root, PATHS.vendoredCli), "metrics", "--pending"],
              { cwd: root, timeout: budget, windowsHide: true, maxBuffer: 1024 * 1024 },
              (error, stdout) => {
                if (error) {
                  log(PATHS.governanceLog, { event: "guard.error", message: `pending decisions not computed (agd metrics --pending): ${error.killed ? `over the ${budget} ms budget` : String(error.message ?? error).split("\n")[0]}` });
                  return resolve(null);
                }
                const lines = String(stdout).split(/\r?\n/).filter((l) => l.trim());
                try {
                  mkdirSync(path.join(root, PATHS.local), { recursive: true });
                  writeFileSync(decisionsFile, JSON.stringify({ key, lines }, null, 2) + "\n");
                } catch {
                  // the cache only saves time
                }
                resolve(lines);
              },
            );
            child.unref?.();
          });
      decisionsJob = { key, promise };
      return promise;
    };
    // Not for the OpenCode that agd spawns to read state (AGD_GUARD_QUIET): it never runs an agd session.
    if (decisionsEnabled() && process.env.AGD_GUARD_QUIET !== "1") {
      try {
        void pendingLines();
      } catch {
        // computed on the first agd request instead
      }
    }
    /** Append a part to OpenCode's system prompt, shaped like the parts already there (they carry `text`). */
    const appendSystem = (system, text) => {
      if (!Array.isArray(system)) return false;
      const sample = system.find((p) => p && typeof p === "object" && typeof p.text === "string");
      if (sample) {
        const { metadata: _metadata, ...fields } = sample;
        system.push(Object.assign(Object.create(Object.getPrototypeOf(sample)), fields, { text }));
        return true;
      }
      if (system.every((p) => typeof p === "string")) {
        system.push(text);
        return true;
      }
      return false;
    };
    const sessionDecisions = new Map(); // sessionID → the block frozen for that session ("" when nothing waits)
    registrations.push(
      await ctx.session.hook("context", async (call) => {
        if (call.agent !== SESSION_DECISIONS_AGENT) return;
        try {
          if (!decisionsEnabled()) return;
          let text = sessionDecisions.get(call.sessionID);
          if (text === undefined) {
            const lines = await pendingLines();
            text = lines?.length ? lines.join("\n") : "";
            sessionDecisions.set(call.sessionID, text);
            while (sessionDecisions.size > 256) sessionDecisions.delete(sessionDecisions.keys().next().value);
            if (text) log(PATHS.governanceLog, { event: "decisions.shown", agent: call.agent, session: call.sessionID, lines: lines.length - 1 });
          }
          if (text) appendSystem(call.system, text);
        } catch (error) {
          log(PATHS.governanceLog, { event: "guard.error", message: `pending decisions not shown: ${error?.message ?? error}` });
        }
      }),
    );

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
    /** The session's preflight while it is still valid (`runtime.preflight_ttl_hours`, 4 hours by default), or null. */
    const validPreflight = (sid, g) => {
      const entry = readPreflight().sessions?.[sid];
      if (!entry) return null;
      const ttl = (g.runtime?.preflight_ttl_hours ?? 4) * 3600e3;
      return Date.now() - Date.parse(entry.at) < ttl ? entry : null;
    };
    const declares = (paths, rel) => paths.some((p) => rel === p || rel.startsWith(`${p.replace(/\/$/, "")}/`) || matchAny(rel, [p]));
    const outsideLogged = new Set();
    registrations.push(
      await ctx.tool.hook("execute.after", async (call) => {
        if (call.tool !== "shell" || call.status !== "completed") return;
        const command = typeof call.input === "object" ? call.input?.command : null;
        // `preflight --help` or an empty request consults nothing: only a real request opens the gate.
        const declared = command ? preflightDeclaration(command) : null;
        if (!declared) return;
        const sid = await rootSession(call.sessionID);
        const data = readPreflight();
        data.sessions = { ...(data.sessions ?? {}), [sid]: { at: nowIso(), agent: call.agent, command: command.slice(0, 300), paths: declared.paths, ids: declared.ids } };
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

    // --- Protected trees around agent shell calls ------------------------------------------------------
    // The shell policy reads the text of a command; a script, `git apply` or a glob can still change protected
    // files. So they are snapshotted (content in memory, bounded) before every agent shell call and compared
    // afterwards. Human-only paths are always restored; the baseline too, unless it is open to this agent
    // (design window: the change is recorded for its CR). Content equal to what Git has committed at HEAD is
    // kept (it came from history: pull, merge, branch switch). What the command wrote is moved to
    // .engineering/local/reverted/, never destroyed. The host cannot fail a call that already completed
    // (only execute.before may reject), so the agent is told through the result of the call.
    const snapshotCache = new Map();
    const shellSnapshots = new Map(); // call id → { snapshot, at }
    let skippedReported = "";
    const callKey = (call) => String(call.id ?? call.sessionID ?? "");
    /** The CLI's stamp of a human-only command that ran since `at` ({ at, command, actor?, cr? }), or null. */
    const cliCommandSince = (at) => {
      try {
        const stamp = JSON.parse(readFileSync(path.join(root, PATHS.cliActivity), "utf8"));
        return Date.parse(stamp.at) >= at ? stamp : null;
      } catch {
        return null;
      }
    };
    /** Predicate: `rel` belongs to change request `cr` (its folder under approved/ or archived/). */
    const ofChange = (g, cr) => {
      const dir = String(g.changes_dir ?? "changes").replace(/\/$/, "");
      return (rel) =>
        /^CR-\d+$/.test(cr) &&
        ["approved", "archived"].some((state) => {
          const folder = rel.startsWith(`${dir}/${state}/`) ? rel.slice(dir.length + state.length + 2).split("/")[0] : "";
          return folder === cr || folder.startsWith(`${cr}-`);
        });
    };
    const appendToResult = (call, note) => {
      try {
        if (call.status === "error") {
          if (call.error && typeof call.error.message === "string") call.error.message = `${call.error.message}\n\n${note}`;
          return;
        }
        const r = call.result ?? {};
        if (Array.isArray(r.content)) call.result = { ...r, content: [...r.content, { type: "text", text: note }] };
        else {
          const text = typeof r.content === "string" ? r.content : typeof r.output === "string" ? r.output : r.output === undefined ? "" : JSON.stringify(r.output);
          call.result = { ...r, content: text ? `${text}\n\n${note}` : note };
        }
      } catch (error) {
        log(PATHS.governanceLog, { event: "guard.error", message: `restored files not reported to the agent: ${error?.message ?? error}` });
      }
    };
    registrations.push(
      await ctx.tool.hook("execute.before", (call) => {
        if (!isShellAction(call.tool)) return;
        try {
          const g = gov();
          if (g.runtime?.protect_shell_writes === false) return;
          const maxFileBytes = g.runtime?.protect_shell_max_file_bytes ?? 1048576;
          const snapshot = snapshotProtected(root, g, snapshotCache, { maxFileBytes });
          shellSnapshots.set(callKey(call), { snapshot, at: Date.now(), head: git(root, ["rev-parse", "--verify", "-q", "HEAD"], { allowFail: true }) || null });
          while (shellSnapshots.size > 32) shellSnapshots.delete(shellSnapshots.keys().next().value); // calls that never reported back
          const skipped = snapshot.skipped.join("\n");
          if (skipped && skipped !== skippedReported) {
            log(PATHS.governanceLog, { event: "shell.snapshot_skipped", files: snapshot.skipped, max_file_bytes: maxFileBytes, message: "too large to keep in memory: changes are reported but cannot be restored" });
          }
          skippedReported = skipped;
        } catch (error) {
          log(PATHS.governanceLog, { event: "guard.error", message: `protected files not snapshotted before the shell call: ${error?.message ?? error}` });
        }
      }),
    );
    registrations.push(
      await ctx.tool.hook("execute.after", (call) => {
        if (!isShellAction(call.tool)) return;
        const taken = shellSnapshots.get(callKey(call));
        if (!taken) return;
        shellSnapshots.delete(callKey(call));
        try {
          const g = gov();
          const diff = changedProtected(root, g, taken.snapshot);
          if (!diff.changed.length && !diff.deleted.length && !diff.created.length) return;
          const window = designWindow(root);
          const open = mayEditBaseline(g, { agent: call.agent, designWindow: window });
          const allowed = (rel) => open && isNormativePath(g, rel) && !matchAny(rel, g.human_only_paths);
          if (window) {
            for (const rel of [...diff.changed, ...diff.deleted, ...diff.created].filter(allowed)) {
              recordDesignEdit(root, rel);
              log(PATHS.governanceLog, { event: "design.edit", cr: window.cr, file: rel, via: "shell", agent: call.agent ?? null, session: call.sessionID });
            }
          }
          const split = (keep) => Object.fromEntries(Object.entries(diff).map(([kind, files]) => [kind, files.filter((rel) => !allowed(rel) && keep(rel))]));
          const some = (set) => set.changed.length + set.deleted.length + set.created.length > 0;
          const command = typeof call.input === "object" ? String(call.input?.command ?? "").slice(0, 300) : "";
          const base = { event: "shell.protected_change", agent: call.agent ?? null, session: call.sessionID, command };
          // Content that is exactly what Git has committed at HEAD came from history (pull, merge, branch switch,
          // or simply back to the committed state), not from an edit: restoring the old content would leave the
          // tree reversing HEAD, and a later `git add -A` would commit that reversal. Kept and logged.
          // Known limit: a command that writes a protected file and commits it in the same call is kept too;
          // the fingerprint gate in CI (`agd verify --diff`) is what catches a baseline commit nobody approved.
          // A deleted file counts only when the commit HEAD was at before the call had it (history removed it);
          // a file Git never tracked, such as an approval not committed yet, is restored.
          const atHead = committedAtHead(root, [...diff.changed, ...diff.deleted, ...diff.created].filter((rel) => !allowed(rel)), { previousHead: taken.head });
          const committed = split((rel) => atHead.has(rel));
          if (some(committed)) log(PATHS.governanceLog, { ...base, ...committed, restored: [], removed: [], unrestorable: [], kept_committed: true });
          let denied = split((rel) => !atHead.has(rel));
          if (!some(denied)) return;
          const stamp = cliCommandSince(taken.at);
          // A human-only agd command (an approval typed in another terminal) ran meanwhile: those files are the human's.
          if (stamp && stamp.actor !== "agent") {
            log(PATHS.governanceLog, { ...base, ...denied, restored: [], removed: [], unrestorable: [], kept_human_command: true });
            return;
          }
          // An agent close the permission check allowed (every criterion replayed): only that CR's own files are kept
          // (change.md, metrics.json), plus the CI results its import wrote when they only grew (no run removed,
          // no failure rewritten).
          if (stamp?.actor === "agent") {
            const inFolder = ofChange(g, String(stamp.cr ?? ""));
            const ciGrew = (rel) => {
              if (rel !== PATHS.ciResults) return false;
              const before = taken.snapshot.files.get(rel);
              if (before && !before.content) return false; // too large to snapshot: never kept
              try {
                return ciResultsOnlyGrew(before?.content ?? null, readFileSync(path.join(root, rel)));
              } catch {
                return false;
              }
            };
            const inChange = (rel) => inFolder(rel) || ciGrew(rel);
            const closeFiles = Object.fromEntries(Object.entries(denied).map(([kind, files]) => [kind, files.filter(inChange)]));
            if (some(closeFiles)) log(PATHS.governanceLog, { ...base, ...closeFiles, restored: [], removed: [], unrestorable: [], kept_agent_close: stamp.cr });
            denied = Object.fromEntries(Object.entries(denied).map(([kind, files]) => [kind, files.filter((rel) => !inChange(rel))]));
            if (!some(denied)) return;
          }
          const entry = { ...base, ...denied };
          const kept = `${PATHS.reverted}/${nowIso().replace(/[:.]/g, "-")}`;
          const done = restoreProtected(root, taken.snapshot, denied, path.join(root, kept));
          // Calls still running were snapshotted with these changes in place: give them the restored state.
          for (const other of shellSnapshots.values()) {
            for (const rel of done.restored) other.snapshot.files.set(rel, taken.snapshot.files.get(rel));
            for (const rel of done.removed) other.snapshot.files.delete(rel);
          }
          log(PATHS.governanceLog, { ...entry, ...done, kept });
          const parts = [];
          if (done.restored.length) parts.push(`restored to their previous content: ${done.restored.join(", ")}`);
          if (done.removed.length) parts.push(`removed (created by the command): ${done.removed.join(", ")}`);
          if (done.unrestorable.length) parts.push(`could not be restored (over the snapshot size limit, or in use): ${done.unrestorable.join(", ")}`);
          appendToResult(
            call,
            `AGD_SHELL_PROTECTED: this command changed protected files, and AGD undid it. Files ${parts.join("; ")}. ` +
              `What the command wrote is kept in ${kept}. Do not repeat it. The baseline (docs/) changes only inside a change request's design window: ` +
              `create the change request ("node ${PATHS.vendoredCli} change new …") and ask the user to type "!agd change design CR-XXXX". ` +
              `Approvals, governance files, agent prompts, skills, the guard and CI workflows are human-only: ask the user to make that change. ` +
              `Content that Git has committed at HEAD (after a pull, merge or branch switch) is never undone; uncommitted or older content is.`,
          );
        } catch (error) {
          log(PATHS.governanceLog, { event: "guard.error", message: `protected files not checked after the shell call: ${error?.message ?? error}` });
        }
      }),
    );

    // --- 1i. Escalation on lack of progress: verification that keeps failing moves the session on ----------
    // The quota fallback (1g) reacts when a provider runs out of quota; this reacts when a model runs out of
    // ideas. A shell call that runs a verification command (ci.verification_command, verification.control_cli,
    // or a pattern of models.json escalation.commands) and exits non-zero extends the session's streak; one that
    // passes ends it. At escalation.after_failures in a row the session moves to the next model of its role's
    // chain it has not stalled on yet, and the agent is told why. With no model left, it is told to stop and
    // report to the human. observe mode only logs. Any failure here leaves the call untouched.
    const stalls = createStallTracker();
    registrations.push(
      await ctx.tool.hook("execute.after", async (call) => {
        if (!isShellAction(call.tool)) return;
        try {
          const m = models();
          const settings = escalationSettings(m);
          if (!settings.after_failures) return;
          const command = typeof call.input === "object" ? String(call.input?.command ?? "") : "";
          const kind = verificationKind(command, gov(), settings);
          if (!kind) return;
          const exit = shellExitCode(call);
          if (exit === null) return;
          const session = String(call.sessionID ?? "");
          const failures = stalls.record(session, exit !== 0);
          if (failures < settings.after_failures) return;
          const from = lastRoute.get(call.sessionID)?.model ?? null;
          const { role, chain } = chainFor(m, call.agent, { designWindow: designWindow(root) });
          const base = { agent: call.agent ?? null, role, from, failures, kind, command: command.slice(0, 300), exit, session, cr: cr() };
          if (m.mode === "observe") {
            stalls.stalled(session, null);
            log(PATHS.routingLog, { event: "escalation", ...base, to: null, observed_only: true });
            return;
          }
          const to = from ? escalationTarget(chain, from, stalls.stalledOn(session), availability(m)) : null;
          if (to) {
            try {
              await ctx.session.switchModel({ sessionID: call.sessionID, model: toRef(to) });
            } catch (error) {
              stalls.stalled(session, null);
              log(PATHS.routingLog, { event: "escalation.failed", ...base, to, message: String(error?.message ?? error) });
              return;
            }
            lastRoute.set(call.sessionID, { ...(lastRoute.get(call.sessionID) ?? {}), model: to });
          }
          stalls.stalled(session, from);
          log(PATHS.routingLog, { event: to ? "escalation" : "escalation.exhausted", ...base, to });
          appendToResult(call, escalationNote({ failures, from, to, kind }));
        } catch (error) {
          log(PATHS.routingLog, { event: "guard.error", message: `escalation not evaluated after the shell call: ${error?.message ?? error}` });
        }
      }),
    );

    // --- 2. Governance over file edits and shell commands --------------------------------------------
    registrations.push(
      await ctx.permission.hook("evaluate", async (request) => {
        if (request.effect === "deny") return;
        const g = gov();
        const active = activeChange(root);
        const window = designWindow(root);
        // An agent close is checked against the criteria the change request states (agentCloseProblems in policy).
        const closeCriteria = (id) => {
          const { criteria, problems } = changeCriteria(findChange(root, g, id));
          if (problems.length) throw new Error(`its acceptance criteria are malformed: ${problems.join("; ")}`);
          return criteria.map((c) => c.id);
        };
        const state = { agent: request.agent, activeChange: active, activeChangeApproved: active ? changeIsApproved(root, g, active.id) : false, designWindow: window, closeCriteria };
        let decision = null;
        const designEdits = [];
        if (isEditAction(request.action)) {
          for (const resource of request.resources ?? []) {
            const rel = relPath(root, resource);
            const d = evaluateEdit(g, rel, state);
            if (window && rel !== null && d.effect !== "deny" && isNormativePath(g, rel)) designEdits.push(rel);
            if (d.effect === "deny") {
              decision = d;
              break;
            }
            // Mandatory preflight: implementation agents read the baseline before touching files.
            if (rel !== null && g.runtime?.require_preflight !== false && !isDesignAgent(g, request.agent) && !matchAny(rel, g.runtime?.preflight_exempt_paths ?? [])) {
              const sid = await rootSession(request.sessionID);
              const done = validPreflight(sid, g);
              // Declared paths are a statement of intent, not a fence: an edit outside them is logged, never denied.
              if (done?.paths?.length && !declares(done.paths, rel) && !outsideLogged.has(`${sid}\n${done.at}\n${rel}`)) {
                outsideLogged.add(`${sid}\n${done.at}\n${rel}`);
                log(PATHS.governanceLog, { event: "preflight.outside_paths", file: rel, declared: done.paths, ids: done.ids ?? [], agent: request.agent ?? null, session: sid });
              }
              if (!done) {
                decision = {
                  code: "AGD_PREFLIGHT_REQUIRED",
                  message:
                    `AGD: no preflight in this session. Before editing, consult the approved baseline: ` +
                    `node ${PATHS.vendoredCli} preflight "<the task in one sentence>" --paths <files you will touch> ` +
                    `(a request of at least ${PREFLIGHT_MIN_WORDS} words; skill engineering-preflight), read the governing items with "agd context", then retry.`,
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
