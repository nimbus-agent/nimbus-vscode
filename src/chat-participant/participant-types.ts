import type {
  AskStreamHandle,
  AskStreamOptions,
  DoraMetricsResult,
  MetricsDoraParams,
  RankedSearchItem,
  RankedSearchParams,
  RankedSearchWithRetrieval,
} from "@nimbus-dev/client";
import type { ParticipantBriefs } from "../egress/gated-client.js";
import type { Logger } from "../logging.js";
import type { UnsupportedLatch } from "../rpc-errors.js";

// A code file attached to a turn — an explicit #file reference (free-form) or the
// active editor's selection/whole file (slash commands). The adapter resolves
// these (fs / vscode) so the pure handler stays vscode-free. `path` is the REAL
// local path: redacted before it is sent to the Gateway, and used to self-exclude
// the active file from citations.
export interface AttachedFile {
  path: string;
  languageId: string;
  code: string;
}

// Stage 2b: the ops vocabulary. The Copilot three (explain/fix/test) were
// retired to quick-ask presets — a local-first client does not compete on
// model quality; it competes on private cross-service context.
export type ParticipantCommand =
  | "incident"
  | "deploys"
  | "owns"
  | "blast"
  | "oncall"
  | "standup"
  | "excellence";

export interface ParticipantRequest {
  prompt: string; // user free text (may be empty for a bare slash command)
  command?: ParticipantCommand;
  attachments: AttachedFile[]; // resolved #file refs (free-form turns)
  selection?: AttachedFile; // active selection / whole file (slash-command turns)
  priorSessionId?: string; // from the prior turn's ChatResult.metadata
}

// A citation carries the REAL local target (opened on click) plus a display
// label. redactPath governs only Gateway-bound prompt context; a citation target
// is a local file the user already has and is never sent anywhere.
export interface CitationRef {
  label: string;
  target: string;
}

export interface ChatResponseSink {
  markdown(text: string): void;
  progress(text: string): void;
  citation(ref: CitationRef): void; // adapter -> response.anchor(uri, label)
  button(title: string, command: string, args?: unknown[]): void; // adapter -> response.button(Command)
}

export interface CancellationLike {
  readonly isCancelled: boolean;
  // Returns a disposable so the handler can unsubscribe in its finally block —
  // a turn that completes without cancelling must not leak the listener.
  onCancelled(cb: () => void): { dispose(): void };
}

export interface ParticipantClientLike {
  askStream(input: string, opts?: AskStreamOptions): AskStreamHandle;
  searchRanked(params?: RankedSearchParams): Promise<RankedSearchItem[]>;
  /**
   * The citation search, WITH the gateway's account of what it actually did. Citations use this
   * rather than `searchRanked`: without it a keyword-only or mid-backfill result reaches the user
   * looking exactly like a complete semantic one.
   */
  searchRankedWithRetrieval(params?: RankedSearchParams): Promise<RankedSearchWithRetrieval>;
  /** The ops briefs, pre-routed through the egress seam. */
  briefs: ParticipantBriefs;
  metricsDora(params: MetricsDoraParams): Promise<DoraMetricsResult>;
  egressHead(): Promise<{ head: string; count: number }>;
}

export interface ParticipantDeps {
  client(): ParticipantClientLike | undefined; // undefined = disconnected
  registerStreamWithHitl(streamId: string): void;
  unregisterStreamWithHitl(streamId: string): void;
  agent(): string; // askAgent() setting; "" = omit
  citationLimit: number;
  reconnectCommand: string; // e.g. "nimbus.troubleshootConnection"
  log: Logger;
  /** The day briefs share the palette's per-connection latch. */
  latch: UnsupportedLatch;
  now(): number;
  /** Links in a brief open only through this. */
  safeUrl(u: string): string | undefined;
}

// The pure handler returns the resolved session id; the adapter maps it onto
// ChatResult.metadata so the next turn in this conversation can thread it.
export interface ParticipantResult {
  sessionId?: string;
}
