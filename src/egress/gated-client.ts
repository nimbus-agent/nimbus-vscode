// THE CHOKE POINT.
//
// This is the only module in src/ permitted to call `.agentInvoke(` or
// `.askStream(` on a Nimbus client; test/unit/egress-choke-point.test.ts
// enforces that. Everything else receives a wrapper from here, with its
// EgressKind fixed at wiring time.

import type {
  CatchupParams,
  ChangelogParams,
  ConflictsParams,
  DecisionsParams,
  ExcellenceParams,
  ExpertParams,
  GhostParams,
  GlossaryParams,
  HuddleParams,
  ImpactParams,
  JanitorParams,
  OncallParams,
  OwnershipParams,
  PreflightParams,
  PremortemParams,
  StandupParams,
  WhyParams,
} from "@nimbus-dev/client";

import type { EgressGate } from "./gate.js";
import type { CancellableRunner } from "./gated-client/cancellable-runner.js";
import { EgressCancelled, GatewayNotConnected } from "./gated-client/errors.js";
import type {
  FanOutResult,
  GatedAgentInvoke,
  GatedBriefs,
  GatedFanOut,
  GatedOncallBrief,
  GatedPremortem,
  GatedTeamDayBriefs,
  GatedWorkflowRun,
  NegotiateSelfParams,
  ParticipantBriefs,
  ProgressRunner,
  RawAgentInvoker,
  RawAskStreamer,
  RawBriefClient,
  RawFanOutClient,
  RawOncallClient,
  RawParticipantBriefClient,
  RawPremortemClient,
  RawTeamDayClient,
  RawWorkflowRunner,
} from "./gated-client/types.js";
import type { EgressKind, EgressMeta } from "./preflight.js";

export {
  type CancellableRunner,
  cancellableRunnerFrom,
} from "./gated-client/cancellable-runner.js";
export { EgressCancelled, GatewayNotConnected, isEgressCancelled } from "./gated-client/errors.js";
export type * from "./gated-client/types.js";

/** The preview's verdict: returns once the send may go ahead, throws if it was cancelled. */
async function passGate(
  gate: EgressGate,
  kind: EgressKind,
  text: string,
  meta: EgressMeta,
): Promise<void> {
  if ((await gate.check(kind, text, meta)) === "cancel") throw new EgressCancelled();
}

/** The client as it is now — after the preview, so a reconnect during it is honoured. */
function liveClient<C>(getClient: () => C | undefined): C {
  const client = getClient();
  if (client === undefined) throw new GatewayNotConnected();
  return client;
}

/**
 * A prompting brief that resolves its client late. The wire object is
 * stringified here, so what the preview shows is what is sent.
 */
function lazyPrompted<C>(
  kind: EgressKind,
  getClient: () => C | undefined,
  gate: EgressGate,
  withProgress: ProgressRunner,
) {
  return async <B>(
    wire: unknown,
    meta: EgressMeta,
    progressTitle: string,
    send: (client: C) => Promise<B>,
  ): Promise<B> => {
    await passGate(gate, kind, JSON.stringify(wire, null, 2), meta);
    const client = liveClient(getClient);
    return withProgress(progressTitle, () => send(client));
  };
}

// The required third argument documents intent: a consumer's *ClientLike shape
// takes an EgressMeta, and only a wrapper built here has one to pass, so wiring
// a raw client is visible on sight in review.
//
// It is NOT a type-level guarantee, and was long commented here as if it were.
// TypeScript assigns a function with FEWER parameters to one with more, so the
// raw NimbusClient's `agentInvoke(input, opts?)` still satisfies ScmClientLike
// and LmToolsClientLike structurally — verified with a standalone probe under
// --strict --exactOptionalPropertyTypes. The enforcement that does hold is
// test/unit/egress-choke-point.test.ts: extension.ts and src/activation/, where
// the real client is held, are checked for the raw member access, and every other
// file naming it must be on that test's (honour-system) ALLOWED list.
export function gateAgentInvoke<R>(
  raw: (input: string, opts: { stream: boolean; agent?: string }) => Promise<R>,
  gate: EgressGate,
  kind: EgressKind,
  // Defaults to running the body bare, so a caller with no progress surface —
  // and every existing test — needs no runner.
  withProgress: ProgressRunner = (_title, body) => body(),
): GatedAgentInvoke<R> {
  return async (input, opts, meta, progressTitle) => {
    await passGate(gate, kind, input, meta);
    if (progressTitle === undefined) return raw(input, opts);
    return withProgress(progressTitle, () => raw(input, opts));
  };
}

// askStream returns its handle synchronously, so this records rather than
// awaits. That is sound because the two askStream surfaces are pass-through by
// design: the text is what the user just typed.
export function gateAskStream<H, O>(
  raw: (input: string, opts?: O) => H,
  gate: EgressGate,
  kind: EgressKind,
  action: string,
): (input: string, opts?: O) => H {
  return (input, opts) => {
    gate.record(kind, input, { action, files: [], omissions: [] });
    return raw(input, opts);
  };
}

// ---------------------------------------------------------------------------
// Raw-client entry points.
//
// These exist so extension.ts and src/activation/ — the ONE place holding a real
// NimbusClient — never have to write `.agentInvoke(` or `.askStream(` themselves.
// Keeping those call shapes inside this file is what lets
// egress-choke-point.test.ts allowlist consumer modules (which only ever hold
// an injected seam) while still catching any new code that reaches for a raw
// client.

export function gateRawAgentInvoke<R>(
  client: RawAgentInvoker<R>,
  gate: EgressGate,
  kind: EgressKind,
  withProgress?: ProgressRunner,
): GatedAgentInvoke<R> {
  return gateAgentInvoke((i, o) => client.agentInvoke(i, o), gate, kind, withProgress);
}

export function gateRawAskStream<H, O>(
  client: RawAskStreamer<H, O>,
  gate: EgressGate,
  kind: EgressKind,
  action: string,
): (input: string, opts?: O) => H {
  return gateAskStream((i, o) => client.askStream(i, o), gate, kind, action);
}

/**
 * {@link gateRawAskStream}, but resolving the client at CALL time.
 *
 * A consumer built once that outlives a reconnect must not hold a client
 * instance: `connection-manager` closes the old `NimbusClient` and binds a NEW
 * one, after which every call through the captured handle throws "IPC client is
 * not connected". The chat controller is exactly that shape — cached for the
 * life of its panel and reset only on panel dispose.
 *
 * The lazy hop lives HERE rather than at the wiring site deliberately:
 * `.askStream(` has to stay inside this file, which is what lets
 * `egress-choke-point.test.ts` prove no other module reaches a raw client.
 * Writing `getClient()?.askStream(…)` in src/activation/ is the obvious shortcut
 * and punches a hole straight through that guard.
 */
export function gateLazyAskStream<H, O>(
  getClient: () => RawAskStreamer<H, O> | undefined,
  gate: EgressGate,
  kind: EgressKind,
  action: string,
  notConnectedMessage: string,
): (input: string, opts?: O) => H {
  return gateAskStream(
    (i, o) => {
      const client = getClient();
      if (client === undefined) throw new Error(notConnectedMessage);
      return client.askStream(i, o);
    },
    gate,
    kind,
    action,
  );
}

/**
 * Quick Ask's stream. Unlike the pass-through askStream surfaces above, the
 * EXTENSION chooses this content, so the gate CHECKS — the modal decides — and
 * a cancel there starts nothing. Only once it clears is the client resolved,
 * so a reconnect while the modal was open sends through the live client, never
 * a closed one. The kind is the caller's, so *Always send here* carries over.
 */
export function gateCheckedAskStream<H, O>(
  getClient: () => RawAskStreamer<H, O> | undefined,
  gate: EgressGate,
  kind: EgressKind,
): (input: string, opts: O, meta: EgressMeta) => Promise<H> {
  return async (input, opts, meta) => {
    await passGate(gate, kind, input, meta);
    return liveClient(getClient).askStream(input, opts);
  };
}

// ---------------------------------------------------------------------------
// Briefs.
//
// The `agents*` family is agent-bound too: the Gateway composes a `brief`
// string from a model. The params are structured rather than assembled prose,
// but a `file`/`ref` is exactly what the leak-check scans for, so these route
// through the same seam and the same gate.
//
// Keeping the agents* call shapes in THIS file is what lets
// egress-choke-point.test.ts allowlist consumers that only ever hold the
// injected GatedBriefs seam.

export function gateRawBriefs(
  client: RawBriefClient,
  gate: EgressGate,
  withProgress: ProgressRunner = (_title, body) => body(),
): GatedBriefs {
  // The seam stringifies, so no call site can send a shape the manifest did not
  // show. Pretty-printed because the modal's "Show full text" renders it raw.
  const run = async <P, B>(
    call: (p: P) => Promise<B>,
    p: P,
    meta: EgressMeta,
    progressTitle: string,
  ): Promise<B> => {
    await passGate(gate, "brief", JSON.stringify(p, null, 2), meta);
    return withProgress(progressTitle, () => call(p));
  };

  return {
    why: (p, meta, title) => run((q: WhyParams) => client.agentsWhy(q), p, meta, title),
    ghost: (p, meta, title) => run((q: GhostParams) => client.agentsGhost(q), p, meta, title),
    conflicts: (p, meta, title) =>
      run((q: ConflictsParams) => client.agentsConflicts(q), p, meta, title),
    huddle: (p, meta, title) => run((q: HuddleParams) => client.agentsHuddle(q), p, meta, title),
    janitor: (p, meta, title) => run((q: JanitorParams) => client.agentsJanitor(q), p, meta, title),
    preflight: (p, meta, title) =>
      run((q: PreflightParams) => client.agentsPreflight(q), p, meta, title),
    ownership: (p, meta, title) =>
      run((q: OwnershipParams) => client.agentsOwnership(q), p, meta, title),
    decisions: (p, meta, title) =>
      run((q: DecisionsParams) => client.agentsDecisions(q), p, meta, title),
    glossary: (p, meta, title) =>
      run((q: GlossaryParams) => client.agentsGlossary(q), p, meta, title),
    changelog: (p, meta, title) =>
      run((q: ChangelogParams) => client.agentsChangelog(q), p, meta, title),
  };
}

// ---------------------------------------------------------------------------
// Workflow runs.
//
// Agent-bound, and the heaviest of the lot: one click can send MANY model
// prompts, expanded Gateway-side from steps saved long before. The extension
// sends only a workflow name, so unlike every other surface here the previewed
// text is a manifest rather than the literal bytes — buildRunManifest says so
// in its omissions instead of implying byte-exactness.
//
// The gate is awaited BEFORE the stream starts. That ordering is the point: a
// run started and then cancelled has already reached the model, and (because
// cancellation lands at the next step boundary) cannot be stopped mid-step.

export function gateRawWorkflowRun<P, H>(
  client: RawWorkflowRunner<P, H>,
  gate: EgressGate,
): GatedWorkflowRun<P, H> {
  return async (params, manifest, meta) => {
    await passGate(gate, "workflow", manifest, meta);
    return client.workflowRunStream(params);
  };
}

// ---------------------------------------------------------------------------
// Participant briefs.
//
// The chat participant's three ops briefs take an argument the user typed after
// a slash command, so they follow the same rule as askStream: record, do not
// prompt. gate.ts splits kinds on exactly this principle — only the surfaces
// where the EXTENSION decides what is sent prompt.
//
// A separate constructor rather than a flag on gateRawBriefs: one function per
// gate behaviour, each named for what it does, and neither reachable by passing
// the wrong argument to the other.

/** The palette's wait for the same three briefs: they can take a model's time. */
export const PARTICIPANT_DAY_TIMEOUT_MS = 120_000;

export function gateRawParticipantBriefs(
  client: RawParticipantBriefClient,
  gate: EgressGate,
): ParticipantBriefs {
  // Stringified by the seam, so no call site can send a shape the ledger did
  // not record. Pretty-printed to match gateRawBriefs.
  const run = async <P, B>(call: (p: P) => Promise<B>, p: P, meta: EgressMeta): Promise<B> => {
    gate.record("participant", JSON.stringify(p, null, 2), meta);
    return call(p);
  };
  const day = { timeoutMs: PARTICIPANT_DAY_TIMEOUT_MS };

  return {
    catchup: (p, meta) => run((q: CatchupParams) => client.agentsCatchup(q), p, meta),
    expert: (p, meta) => run((q: ExpertParams) => client.agentsExpert(q), p, meta),
    impact: (p, meta) => run((q: ImpactParams) => client.agentsImpact(q), p, meta),
    // The day briefs: the wire object is built from named fields, so nothing the
    // ledger did not record can ride along.
    oncall: (p, meta) => {
      const wire: OncallParams = {
        ...(p.incidentId === undefined ? {} : { incidentId: p.incidentId }),
        ...(p.service === undefined ? {} : { service: p.service }),
      };
      return run((q: OncallParams) => client.agentsOncall(q, day), wire, meta);
    },
    standup: (p, meta) => {
      const wire: StandupParams = { ...(p.sinceMs === undefined ? {} : { sinceMs: p.sinceMs }) };
      return run((q: StandupParams) => client.agentsStandup(q, day), wire, meta);
    },
    excellence: (p, meta) => {
      const wire: ExcellenceParams = {
        ...(p.service === undefined ? {} : { service: p.service }),
        ...(p.team === undefined ? {} : { team: p.team }),
        ...(p.windowDays === undefined ? {} : { windowDays: p.windowDays }),
      };
      return run((q: ExcellenceParams) => client.agentsExcellence(q, day), wire, meta);
    },
  };
}

// ---------------------------------------------------------------------------
// Pre-mortem.
//
// Writes on the Gateway (paused watchers) and may reach a model, so it has its
// own kind and an always-prompt gate. Only `epicRef` is ever sent: nothing else the
// params could carry is reachable from here. The client is resolved AFTER the
// gate clears, so a reconnect while the preview (or its Show full text tab) was
// open sends through the live client rather than a closed one.

export const PREMORTEM_TIMEOUT_MS = 120_000;

export function gatePremortem(
  getClient: () => RawPremortemClient | undefined,
  gate: EgressGate,
  withProgress: ProgressRunner = (_title, body) => body(),
): GatedPremortem {
  const run = lazyPrompted("premortem", getClient, gate, withProgress);
  return async (epicRef, meta, progressTitle) => {
    const params: PremortemParams = { epicRef };
    return run(params, meta, progressTitle, (client) =>
      client.agentsPremortem(params, { timeoutMs: PREMORTEM_TIMEOUT_MS }),
    );
  };
}

// ---------------------------------------------------------------------------
// On-call brief.
//
// A prompting brief under the shared "brief" kind. Same lazy-client rule as
// gatePremortem: the client is resolved only after the gate says send, so a
// reconnect during the preview sends through the live client.

export const ONCALL_TIMEOUT_MS = 120_000;

export function gateOncallBrief(
  getClient: () => RawOncallClient | undefined,
  gate: EgressGate,
  withProgress: ProgressRunner = (_title, body) => body(),
): GatedOncallBrief {
  const run = lazyPrompted("brief", getClient, gate, withProgress);
  return async (params, meta, progressTitle) =>
    run(params, meta, progressTitle, (client) =>
      client.agentsOncall(params, { timeoutMs: ONCALL_TIMEOUT_MS }),
    );
}

// ---------------------------------------------------------------------------
// Standup, the contribution record and service health.
//
// Three prompting briefs under the shared "brief" kind, resolved lazily like
// the on-call brief. Each builds its wire object from NAMED fields only, never
// a spread, so a caller's extra key cannot reach the Gateway and the preview is
// exactly what is sent. The contribution record is about the owner only: its
// params type has no subject field, and nothing here names one.

export const TEAM_DAY_TIMEOUT_MS = 120_000;

export function gateTeamDayBriefs(
  getClient: () => RawTeamDayClient | undefined,
  gate: EgressGate,
  withProgress: ProgressRunner = (_title, body) => body(),
): GatedTeamDayBriefs {
  const run = lazyPrompted("brief", getClient, gate, withProgress);
  const options = { timeoutMs: TEAM_DAY_TIMEOUT_MS };
  return {
    standup: (p, meta, title) => {
      const wire: StandupParams = {
        ...(p.sinceMs === undefined ? {} : { sinceMs: p.sinceMs }),
      };
      return run(wire, meta, title, (c) => c.agentsStandup(wire, options));
    },
    negotiate: (p, meta, title) => {
      const wire: NegotiateSelfParams = {
        ...(p.sinceMs === undefined ? {} : { sinceMs: p.sinceMs }),
      };
      return run(wire, meta, title, (c) => c.agentsNegotiate(wire, options));
    },
    excellence: (p, meta, title) => {
      const wire: ExcellenceParams = {
        ...(p.service === undefined ? {} : { service: p.service }),
        ...(p.team === undefined ? {} : { team: p.team }),
        ...(p.windowDays === undefined ? {} : { windowDays: p.windowDays }),
      };
      return run(wire, meta, title, (c) => c.agentsExcellence(wire, options));
    },
  };
}

// ---------------------------------------------------------------------------
// Compare agents: one prompt, several agents.
//
// One preview for the one text every agent receives (kind "compare", which
// always prompts), then one client — resolved after the preview, as the
// pre-mortem's is — for every call, in parallel, each settled on its own. The
// runner owns the cancellable progress: a cancel returns "cancelled" at once and
// the calls already sent run on, their settlements unobserved.

export const FAN_OUT_TIMEOUT_MS = 120_000;

export function gateRawFanOut(
  getClient: () => RawFanOutClient | undefined,
  gate: EgressGate,
  run: CancellableRunner,
  now: () => number,
): GatedFanOut {
  return async (input, agents, meta, progressTitle) => {
    await passGate(gate, "compare", input, meta);
    const client = liveClient(getClient);
    return run(progressTitle, () =>
      Promise.all(
        agents.map(async (agent): Promise<FanOutResult> => {
          const opts =
            agent === undefined
              ? { stream: false, timeoutMs: FAN_OUT_TIMEOUT_MS }
              : { stream: false, agent, timeoutMs: FAN_OUT_TIMEOUT_MS };
          const start = now();
          try {
            const value = await client.agentInvoke(input, opts);
            return { agent, ok: true, value, ms: now() - start };
          } catch (error) {
            return { agent, ok: false, error, ms: now() - start };
          }
        }),
      ),
    );
  };
}
