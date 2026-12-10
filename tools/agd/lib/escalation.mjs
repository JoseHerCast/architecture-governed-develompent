// Escalation on lack of progress: when a session's verification keeps failing, move it to another model.
//
// The quota fallback (guard section 1g) reacts when a provider runs out of quota. This reacts when a model
// runs out of ideas: `escalation.after_failures` verification runs in a row that fail in the same session,
// with no passing run in between, move that session to the next model of its role's chain that it has not
// stalled on yet. When the chain has no such model left, the agent is told to stop changing code and report
// to the human. Deterministic: only exit codes of recognised verification commands count, never a judgement
// of the model's output.
//
// A verification command is one of:
//   - governance.json `ci.verification_command` (the project's tests, linters, build),
//   - governance.json `verification.control_cli` (the app's control CLI, which also runs the replays),
//   - any regular expression of models.json `escalation.commands` (e.g. "^npm test", "\\bpytest\\b").
import { modelMatches, parseModelRef } from "./policy.mjs";
import { nextAvailable } from "./profiles.mjs";

export const DEFAULT_ESCALATION = { after_failures: 3, commands: [] };

/** models.json `escalation`, with defaults. `after_failures` 0 (or less) switches escalation off. */
export function escalationSettings(models) {
  const own = models?.escalation ?? {};
  const after = Number(own.after_failures ?? DEFAULT_ESCALATION.after_failures);
  return {
    after_failures: Number.isFinite(after) ? Math.max(0, Math.floor(after)) : DEFAULT_ESCALATION.after_failures,
    commands: [own.commands ?? []].flat().map(String).filter((s) => s.trim()),
  };
}

/** Invalid regular expressions of `escalation.commands` ([{ pattern, message }]); `agd models check` reports them. */
export function invalidEscalationPatterns(models) {
  const out = [];
  for (const pattern of escalationSettings(models).commands) {
    try {
      new RegExp(pattern);
    } catch (error) {
      out.push({ pattern, message: error.message });
    }
  }
  return out;
}

/** Why `command` is a verification command ("ci.verification_command", "verification.control_cli", "escalation.commands"), or null. */
export function verificationKind(command, gov, settings) {
  const text = String(command ?? "").trim();
  if (!text) return null;
  const configured = (value) => String(value ?? "").trim();
  const ci = configured(gov?.ci?.verification_command);
  if (ci && text.includes(ci)) return "ci.verification_command";
  const cli = configured(gov?.verification?.control_cli);
  if (cli && text.includes(cli)) return "verification.control_cli";
  for (const pattern of settings?.commands ?? []) {
    try {
      if (new RegExp(pattern).test(text)) return "escalation.commands";
    } catch {
      // reported by `agd models check`; an invalid pattern matches nothing
    }
  }
  return null;
}

/**
 * The exit code of a completed shell call as OpenCode 2.2.5 reports it (`result.metadata.exit`, also
 * `result.output.exit`), or null when it is not known: a call the permission layer refused (status "error")
 * never ran, so it is neither a failure nor a success of the verification.
 */
export function shellExitCode(call) {
  if (call?.status !== "completed") return null;
  const r = call.result ?? {};
  for (const value of [r.metadata?.exit, r.output?.exit, r.metadata?.exitCode]) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return null;
}

/**
 * Consecutive failing verification runs per session, and the models each session has already stalled on.
 * `record(session, failed)` returns the current streak; `stalled(session, model)` remembers a model the
 * session leaves and resets the streak.
 */
export function createStallTracker({ maxSessions = 256 } = {}) {
  const sessions = new Map(); // sessionID → { failures, stalledOn: string[] }
  const entry = (session) => {
    const key = String(session ?? "");
    let s = sessions.get(key);
    if (!s) {
      s = { failures: 0, stalledOn: [] };
      sessions.set(key, s);
      while (sessions.size > maxSessions) sessions.delete(sessions.keys().next().value);
    }
    return s;
  };
  return {
    record(session, failed) {
      const s = entry(session);
      s.failures = failed ? s.failures + 1 : 0;
      return s.failures;
    },
    stalled(session, model) {
      const s = entry(session);
      if (model && !s.stalledOn.includes(model)) s.stalledOn.push(model);
      s.failures = 0;
    },
    stalledOn: (session) => [...entry(session).stalledOn],
  };
}

/**
 * The model to escalate to: the first available link of `chain` that is neither the current model nor one the
 * session already stalled on; null when none is left. `isAvailable(providerID)` as in the quota fallback.
 */
export function escalationTarget(chain, current, stalledOn, isAvailable) {
  const currentRef = parseModelRef(current);
  const tried = (ref) => (currentRef && modelMatches(currentRef, ref)) || stalledOn.some((m) => { const p = parseModelRef(m); return p && modelMatches(p, ref); });
  const rest = (chain ?? []).filter((ref) => !tried(ref));
  if (!rest.length) return null;
  return nextAvailable(rest, () => false, isAvailable);
}

/** The note appended to the failing verification's result, for the agent. */
export function escalationNote({ failures, from, to, kind }) {
  const head = `AGD_NO_PROGRESS: ${failures} verification runs in a row failed in this session (${kind})`;
  if (to) {
    return (
      `${head}. AGD moved this session from ${from} to ${to}. ` +
      `Before editing again: re-read the failure output above, state the root cause in one or two sentences, ` +
      `and change the approach instead of repeating the last fix.`
    );
  }
  return (
    `${head}, and no other model of this role is left to try (escalation.after_failures in models.json). ` +
    `Stop changing code. Report to the human: what fails (the command and the key lines of its output), ` +
    `what you tried, and your best hypothesis. Wait for their answer.`
  );
}
