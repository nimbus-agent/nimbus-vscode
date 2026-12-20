import type {
  CatchupBrief,
  CatchupParams,
  ChangelogBrief,
  ChangelogParams,
  ConflictBrief,
  ConflictsParams,
  DecisionsBrief,
  DecisionsParams,
  ExcellenceBrief,
  ExcellenceParams,
  ExpertBrief,
  ExpertParams,
  GhostBrief,
  GhostParams,
  GlossaryBrief,
  GlossaryParams,
  HuddleBrief,
  HuddleParams,
  ImpactBrief,
  ImpactParams,
  JanitorBrief,
  JanitorParams,
  NegotiateBrief,
  OncallBrief,
  OncallParams,
  OwnershipBrief,
  OwnershipParams,
  PreflightBrief,
  PreflightParams,
  PremortemBrief,
  PremortemParams,
  StandupBrief,
  StandupParams,
  WhyBrief,
  WhyParams,
} from "@nimbus-dev/client";

import type { EgressGate } from "./gate.js";
import type { EgressKind, EgressMeta } from "./preflight.js";

// THE CHOKE POINT.
//
// This is the only module in src/ permitted to call `.agentInvoke(` or
// `.askStream(` on a Nimbus client; test/unit/egress-choke-point.test.ts
// enforces that. Everything else receives a wrapper from here, with its
// EgressKind fixed at wiring time.

// Thrown instead of returned because the SCM helper already treats an
// `undefined` reply as "the agent returned no reply" — a cancelled send would
// otherwise show the wrong message. A distinguishable error keeps every call
// site's signature unchanged.
export class EgressCancelled extends Error {
  constructor() {
    super("Nimbus: send cancelled at the pre-flight preview.");
    this.name = "EgressCancelled";
  }
}

export function isEgressCancelled(e: unknown): boolean {
  return e instanceof EgressCancelled;
}

export type GatedAgentInvoke<R> = (
  input: string,
  opts: { stream: boolean; agent?: string },
  meta: EgressMeta,
  /**
   * Progress title for the send itself. Shown only after the gate clears, so a
   * "sending…" notification never appears over the preview that is still asking
   * whether to send. Omit for a silent send.
   */
  progressTitle?: string,
) => Promise<R>;

/**
 * Runs `body` under a progress indicator. Injected rather than imported so this
 * module stays free of `vscode` and the ordering below stays unit-testable.
 */
export type ProgressRunner = <R>(title: string, body: () => Promise<R>) => Promise<R>;

// The required third argument documents intent: a consumer's *ClientLike shape
// takes an EgressMeta, and only a wrapper built here has one to pass, so wiring
// a raw client is visible on sight in review.
//
// It is NOT a type-level guarantee, and was long commented here as if it were.
// TypeScript assigns a function with FEWER parameters to one with more, so the
// raw NimbusClient's `agentInvoke(input, opts?)` still satisfies ScmClientLike
// and LmToolsClientLike structurally — verified with a standalone probe under
// --strict --exactOptionalPropertyTypes. The enforcement that does hold is
// test/unit/egress-choke-point.test.ts: extension.ts, the one place holding a
// real client, is checked for the raw member access, and every other file
// naming it must be on that test's (honour-system) ALLOWED list.
export function gateAgentInvoke<R>(
  raw: (input: string, opts: { stream: boolean; agent?: string }) => Promise<R>,
  gate: EgressGate,
  kind: EgressKind,
  // Defaults to running the body bare, so a caller with no progress surface —
  // and every existing test — needs no runner.
  withProgress: ProgressRunner = (_title, body) => body(),
): GatedAgentInvoke<R> {
  return async (input, opts, meta, progressTitle) => {
    if ((await gate.check(kind, input, meta)) === "cancel") throw new EgressCancelled();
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
// These exist so the wiring in extension.ts — the ONE place holding a real
// NimbusClient — never has to write `.agentInvoke(` or `.askStream(` itself.
// Keeping those call shapes inside this file is what lets
// egress-choke-point.test.ts allowlist consumer modules (which only ever hold
// an injected seam) while still catching any new code that reaches for a raw
// client.

export interface RawAgentInvoker<R> {
  agentInvoke(input: string, opts: { stream: boolean; agent?: string }): Promise<R>;
}

export interface RawAskStreamer<H, O> {
  askStream(input: string, opts?: O): H;
}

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
 * Writing `getClient()?.askStream(…)` in extension.ts is the obvious shortcut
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

/** No client was left once the gate cleared: the Gateway went away during the preview. */
export class GatewayNotConnected extends Error {
  constructor() {
    super("not connected");
    this.name = "GatewayNotConnected";
  }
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
    if ((await gate.check(kind, input, meta)) === "cancel") throw new EgressCancelled();
    const client = getClient();
    if (client === undefined) throw new GatewayNotConnected();
    return client.askStream(input, opts);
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

export interface RawBriefClient {
  agentsWhy(p: WhyParams, o?: { timeoutMs?: number }): Promise<WhyBrief>;
  agentsGhost(p: GhostParams, o?: { timeoutMs?: number }): Promise<GhostBrief>;
  agentsConflicts(p: ConflictsParams, o?: { timeoutMs?: number }): Promise<ConflictBrief>;
  agentsHuddle(p?: HuddleParams, o?: { timeoutMs?: number }): Promise<HuddleBrief>;
  agentsJanitor(p: JanitorParams, o?: { timeoutMs?: number }): Promise<JanitorBrief>;
  agentsPreflight(p: PreflightParams, o?: { timeoutMs?: number }): Promise<PreflightBrief>;
  agentsOwnership(p: OwnershipParams, o?: { timeoutMs?: number }): Promise<OwnershipBrief>;
  agentsDecisions(p: DecisionsParams, o?: { timeoutMs?: number }): Promise<DecisionsBrief>;
  agentsGlossary(p: GlossaryParams, o?: { timeoutMs?: number }): Promise<GlossaryBrief>;
  agentsChangelog(p: ChangelogParams, o?: { timeoutMs?: number }): Promise<ChangelogBrief>;
}

/** A brief call that has already passed the gate. Throws EgressCancelled if not. */
export type GatedBrief<P, B> = (p: P, meta: EgressMeta, progressTitle: string) => Promise<B>;

export interface GatedBriefs {
  why: GatedBrief<WhyParams, WhyBrief>;
  ghost: GatedBrief<GhostParams, GhostBrief>;
  conflicts: GatedBrief<ConflictsParams, ConflictBrief>;
  huddle: GatedBrief<HuddleParams, HuddleBrief>;
  janitor: GatedBrief<JanitorParams, JanitorBrief>;
  preflight: GatedBrief<PreflightParams, PreflightBrief>;
  ownership: GatedBrief<OwnershipParams, OwnershipBrief>;
  decisions: GatedBrief<DecisionsParams, DecisionsBrief>;
  glossary: GatedBrief<GlossaryParams, GlossaryBrief>;
  changelog: GatedBrief<ChangelogParams, ChangelogBrief>;
}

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
    if ((await gate.check("brief", JSON.stringify(p, null, 2), meta)) === "cancel") {
      throw new EgressCancelled();
    }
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

export interface RawWorkflowRunner<P, H> {
  workflowRunStream(params: P): H;
}

/** A workflow run that has passed the gate. Throws EgressCancelled if not. */
export type GatedWorkflowRun<P, H> = (
  params: P,
  /** The rendered manifest — what the pre-flight modal shows. */
  manifest: string,
  meta: EgressMeta,
) => Promise<H>;

export function gateRawWorkflowRun<P, H>(
  client: RawWorkflowRunner<P, H>,
  gate: EgressGate,
): GatedWorkflowRun<P, H> {
  return async (params, manifest, meta) => {
    if ((await gate.check("workflow", manifest, meta)) === "cancel") throw new EgressCancelled();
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

export interface RawParticipantBriefClient {
  agentsCatchup(p?: CatchupParams, o?: { timeoutMs?: number }): Promise<CatchupBrief>;
  agentsExpert(p: ExpertParams, o?: { timeoutMs?: number }): Promise<ExpertBrief>;
  agentsImpact(p: ImpactParams, o?: { timeoutMs?: number }): Promise<ImpactBrief>;
  agentsOncall(p?: OncallParams, o?: { timeoutMs?: number }): Promise<OncallBrief>;
  agentsStandup(p?: StandupParams, o?: { timeoutMs?: number }): Promise<StandupBrief>;
  agentsExcellence(p?: ExcellenceParams, o?: { timeoutMs?: number }): Promise<ExcellenceBrief>;
}

/** The palette's wait for the same three briefs: they can take a model's time. */
export const PARTICIPANT_DAY_TIMEOUT_MS = 120_000;

/** No progressTitle: the chat turn already renders its own progress. */
export type ParticipantBrief<P, B> = (p: P, meta: EgressMeta) => Promise<B>;

export interface ParticipantBriefs {
  catchup: ParticipantBrief<CatchupParams, CatchupBrief>;
  expert: ParticipantBrief<ExpertParams, ExpertBrief>;
  impact: ParticipantBrief<ImpactParams, ImpactBrief>;
  oncall: ParticipantBrief<OncallParams, OncallBrief>;
  standup: ParticipantBrief<StandupParams, StandupBrief>;
  excellence: ParticipantBrief<ExcellenceParams, ExcellenceBrief>;
}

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

export interface RawPremortemClient {
  agentsPremortem(p: PremortemParams, o?: { timeoutMs?: number }): Promise<PremortemBrief>;
}

export type GatedPremortem = (
  epicRef: string,
  meta: EgressMeta,
  progressTitle: string,
) => Promise<PremortemBrief>;

export function gatePremortem(
  getClient: () => RawPremortemClient | undefined,
  gate: EgressGate,
  withProgress: ProgressRunner = (_title, body) => body(),
): GatedPremortem {
  return async (epicRef, meta, progressTitle) => {
    const params: PremortemParams = { epicRef };
    if ((await gate.check("premortem", JSON.stringify(params, null, 2), meta)) === "cancel") {
      throw new EgressCancelled();
    }
    const client = getClient();
    if (client === undefined) throw new GatewayNotConnected();
    return withProgress(progressTitle, () =>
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

export interface RawOncallClient {
  agentsOncall(p?: OncallParams, o?: { timeoutMs?: number }): Promise<OncallBrief>;
}

export type GatedOncallBrief = (
  params: OncallParams,
  meta: EgressMeta,
  progressTitle: string,
) => Promise<OncallBrief>;

export function gateOncallBrief(
  getClient: () => RawOncallClient | undefined,
  gate: EgressGate,
  withProgress: ProgressRunner = (_title, body) => body(),
): GatedOncallBrief {
  return async (params, meta, progressTitle) => {
    if ((await gate.check("brief", JSON.stringify(params, null, 2), meta)) === "cancel") {
      throw new EgressCancelled();
    }
    const client = getClient();
    if (client === undefined) throw new GatewayNotConnected();
    return withProgress(progressTitle, () =>
      client.agentsOncall(params, { timeoutMs: ONCALL_TIMEOUT_MS }),
    );
  };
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

/** The contribution record's params as this extension may send them. */
export type NegotiateSelfParams = { readonly sinceMs?: number };

export interface RawTeamDayClient {
  agentsStandup(p?: StandupParams, o?: { timeoutMs?: number }): Promise<StandupBrief>;
  agentsNegotiate(p?: NegotiateSelfParams, o?: { timeoutMs?: number }): Promise<NegotiateBrief>;
  agentsExcellence(p?: ExcellenceParams, o?: { timeoutMs?: number }): Promise<ExcellenceBrief>;
}

export interface GatedTeamDayBriefs {
  standup: GatedBrief<StandupParams, StandupBrief>;
  negotiate: GatedBrief<NegotiateSelfParams, NegotiateBrief>;
  excellence: GatedBrief<ExcellenceParams, ExcellenceBrief>;
}

export function gateTeamDayBriefs(
  getClient: () => RawTeamDayClient | undefined,
  gate: EgressGate,
  withProgress: ProgressRunner = (_title, body) => body(),
): GatedTeamDayBriefs {
  async function run<W, B>(
    wire: W,
    meta: EgressMeta,
    progressTitle: string,
    send: (client: RawTeamDayClient) => Promise<B>,
  ): Promise<B> {
    if ((await gate.check("brief", JSON.stringify(wire, null, 2), meta)) === "cancel") {
      throw new EgressCancelled();
    }
    const client = getClient();
    if (client === undefined) throw new GatewayNotConnected();
    return withProgress(progressTitle, () => send(client));
  }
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

export type FanOutResult =
  | { agent: string | undefined; ok: true; value: unknown; ms: number }
  | { agent: string | undefined; ok: false; error: unknown; ms: number };

export interface RawFanOutClient {
  agentInvoke(
    input: string,
    opts: { stream: boolean; agent?: string; timeoutMs?: number },
  ): Promise<unknown>;
}

export type CancellableRunner = <R>(
  title: string,
  body: (cancelled: () => boolean) => Promise<R>,
) => Promise<R | "cancelled">;

export type GatedFanOut = (
  input: string,
  agents: readonly (string | undefined)[],
  meta: EgressMeta,
  progressTitle: string,
) => Promise<FanOutResult[] | "cancelled">;

export function gateRawFanOut(
  getClient: () => RawFanOutClient | undefined,
  gate: EgressGate,
  run: CancellableRunner,
  now: () => number,
): GatedFanOut {
  return async (input, agents, meta, progressTitle) => {
    if ((await gate.check("compare", input, meta)) === "cancel") throw new EgressCancelled();
    const client = getClient();
    if (client === undefined) throw new GatewayNotConnected();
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

/**
 * A {@link CancellableRunner} over a progress runner that hands the body a
 * cancellation token: a cancel resolves `"cancelled"` at once, the body's later
 * settlement is ignored, and the listener is disposed either way.
 */
export function cancellableRunnerFrom(
  runWithToken: <R>(
    title: string,
    body: (token: { onCancellationRequested(cb: () => void): { dispose(): void } }) => Promise<R>,
  ) => Promise<R>,
): CancellableRunner {
  return <R>(title: string, body: (cancelled: () => boolean) => Promise<R>) =>
    runWithToken<R | "cancelled">(
      title,
      (token) =>
        new Promise<R | "cancelled">((resolve, reject) => {
          let done = false;
          const sub = token.onCancellationRequested(() => {
            if (done) return;
            done = true;
            sub.dispose();
            resolve("cancelled");
          });
          body(() => done).then(
            (v) => {
              if (done) return;
              done = true;
              sub.dispose();
              resolve(v);
            },
            (e: unknown) => {
              if (done) return;
              done = true;
              sub.dispose();
              reject(e);
            },
          );
        }),
    );
}
