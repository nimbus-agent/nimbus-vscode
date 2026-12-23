import type {
  BriefingGetResult,
  BriefingLatestResult,
  BriefingListParams,
  BriefingListResult,
  BriefingStatusResult,
} from "@nimbus-dev/client";
import type { Logger } from "../logging.js";
import { errMsg } from "../logging.js";
import { oneLine } from "../markdown-text.js";
import { isMethodNotFound, rpcErrorToken, type UnsupportedLatch } from "../rpc-errors.js";

// The morning briefing's reads, as a structural seam. All four read the Gateway's
// stored runs and reach no model, so they sit outside the gate. The run-now RPC
// is deliberately absent (owner ruling 2026-12-15: nothing in the editor
// runs a briefing): never expose it.
export interface BriefingClientLike {
  briefingLatest(): Promise<BriefingLatestResult>;
  briefingList(p?: BriefingListParams): Promise<BriefingListResult>;
  briefingGet(id: string): Promise<BriefingGetResult>;
  briefingStatus(): Promise<BriefingStatusResult>;
}

export const BRIEFING_METHODS = [
  "briefing.latest",
  "briefing.list",
  "briefing.get",
  "briefing.status",
] as const;

export const BRIEFING_UNSUPPORTED =
  "This Gateway has no morning briefing — update the Nimbus Gateway (10.53 or later).";

export type BriefingFailure =
  | { kind: "unsupported"; message: string }
  | { kind: "notFound" }
  | { kind: "failed"; message: string };

export function classifyBriefingError(
  e: unknown,
  latch: UnsupportedLatch,
  log: Logger,
): BriefingFailure {
  const token = rpcErrorToken(e);
  if (token === "ERR_BRIEFING_NOT_FOUND") {
    log.info(`briefing: run not found: ${oneLine(errMsg(e))}`);
    return { kind: "notFound" };
  }
  if (isMethodNotFound(e)) {
    for (const m of BRIEFING_METHODS) latch.set(m, BRIEFING_UNSUPPORTED);
    log.info("briefing: the Gateway has no such method");
    return { kind: "unsupported", message: BRIEFING_UNSUPPORTED };
  }
  // The caller logs the method and code; the message is for the UI only.
  return { kind: "failed", message: oneLine(errMsg(e)) };
}

// All four keys are set together, so one key stands for all.
/** The message if a `-32601` has latched the briefing off until reconnect. */
export function latchedBriefing(latch: UnsupportedLatch): string | undefined {
  return latch.get(BRIEFING_METHODS[0]);
}
