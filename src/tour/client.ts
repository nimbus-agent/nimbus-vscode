import type { TourPlanParams, TourPlanResult } from "@nimbus-dev/client";
import { jsonRpcErrorCode } from "@nimbus-dev/client";
import type { Logger } from "../logging.js";
import { errMsg } from "../logging.js";
import { plainLine } from "../markdown-text.js";
import { isMethodNotFound, type UnsupportedLatch } from "../rpc-errors.js";

// The tour's one read, as a structural seam. It reads the local index and
// reaches no model, so it sits outside the gate. No `vscode`.
export interface TourClientLike {
  tourPlan(p?: TourPlanParams): Promise<TourPlanResult>;
}

export const TOUR_METHOD = "tour.plan";

const LOG_MAX = 500;

export const TOUR_UNSUPPORTED =
  "This Gateway has no tour — update the Nimbus Gateway (7.31 or later), or it was started without a local index.";

export const TOUR_NO_INDEX =
  "This Gateway was started without a local index, so it has nothing to tour.";

export type TourFailure =
  | { kind: "unsupported"; message: string }
  | { kind: "noIndex"; message: string }
  | { kind: "invalid"; message: string }
  | { kind: "failed"; message: string };

/**
 * A failed `tour.plan`, latching a `-32601`. The caller logs the method and
 * code; `message` is the Gateway's own for `invalid` and `failed`, for the UI.
 */
export function classifyTourError(e: unknown, latch: UnsupportedLatch, log: Logger): TourFailure {
  if (isMethodNotFound(e)) {
    latch.set(TOUR_METHOD, TOUR_UNSUPPORTED);
    log.info("tour: the Gateway has no such method");
    return { kind: "unsupported", message: TOUR_UNSUPPORTED };
  }
  const code = jsonRpcErrorCode(e);
  if (code === -32603) {
    log.info(`tour: ${plainLine(errMsg(e), LOG_MAX)}`);
    return { kind: "noIndex", message: TOUR_NO_INDEX };
  }
  if (code === -32602) {
    log.info(`tour: ${plainLine(errMsg(e), LOG_MAX)}`);
    return { kind: "invalid", message: errMsg(e) };
  }
  return { kind: "failed", message: errMsg(e) };
}
