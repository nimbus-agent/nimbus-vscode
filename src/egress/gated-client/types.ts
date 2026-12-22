// The shapes on both sides of the choke point: what each gate needs from a raw
// client, and what it hands to consumers. Types only; no call lives here.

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
import type { EgressMeta } from "../preflight.js";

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

export interface RawAgentInvoker<R> {
  agentInvoke(input: string, opts: { stream: boolean; agent?: string }): Promise<R>;
}

export interface RawAskStreamer<H, O> {
  askStream(input: string, opts?: O): H;
}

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

export interface RawParticipantBriefClient {
  agentsCatchup(p?: CatchupParams, o?: { timeoutMs?: number }): Promise<CatchupBrief>;
  agentsExpert(p: ExpertParams, o?: { timeoutMs?: number }): Promise<ExpertBrief>;
  agentsImpact(p: ImpactParams, o?: { timeoutMs?: number }): Promise<ImpactBrief>;
  agentsOncall(p?: OncallParams, o?: { timeoutMs?: number }): Promise<OncallBrief>;
  agentsStandup(p?: StandupParams, o?: { timeoutMs?: number }): Promise<StandupBrief>;
  agentsExcellence(p?: ExcellenceParams, o?: { timeoutMs?: number }): Promise<ExcellenceBrief>;
}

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

export interface RawPremortemClient {
  agentsPremortem(p: PremortemParams, o?: { timeoutMs?: number }): Promise<PremortemBrief>;
}

export type GatedPremortem = (
  epicRef: string,
  meta: EgressMeta,
  progressTitle: string,
) => Promise<PremortemBrief>;

export interface RawOncallClient {
  agentsOncall(p?: OncallParams, o?: { timeoutMs?: number }): Promise<OncallBrief>;
}

export type GatedOncallBrief = (
  params: OncallParams,
  meta: EgressMeta,
  progressTitle: string,
) => Promise<OncallBrief>;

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

export type FanOutResult =
  | { agent: string | undefined; ok: true; value: unknown; ms: number }
  | { agent: string | undefined; ok: false; error: unknown; ms: number };

export interface RawFanOutClient {
  agentInvoke(
    input: string,
    opts: { stream: boolean; agent?: string; timeoutMs?: number },
  ): Promise<unknown>;
}

export type GatedFanOut = (
  input: string,
  agents: readonly (string | undefined)[],
  meta: EgressMeta,
  progressTitle: string,
) => Promise<FanOutResult[] | "cancelled">;
