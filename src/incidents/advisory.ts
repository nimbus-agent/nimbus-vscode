import type { IncidentAdvisoryResult } from "@nimbus-dev/client";
import type { Logger } from "../logging.js";
import { isMethodNotFound, rpcDataToken, type UnsupportedLatch } from "../rpc-errors.js";
import type { SidebarItem } from "../sidebar/tree-view.js";

// Pure: whether advisory mode is on. Advisory mode refuses *running* a
// remediation (and undo), not listing one or a dry run, so the tabs keep both
// command lines and only add a sentence. Turning it on or off stays at the
// terminal. Reaches no model, so outside the pre-flight gate. No `vscode`.

export interface AdvisoryClientLike {
  incidentAdvisory(): Promise<IncidentAdvisoryResult>;
}

/** Latched apart from the incident reads: a Gateway without it still has records. */
export const ADVISORY_METHOD = "incident.advisory";

export const ADVISORY_TAB_LINE =
  "Advisory mode is on: running a remediation is refused until `nimbus incident advisory off`.";

export const ADVISORY_ROW: SidebarItem = {
  id: "nimbus.incidents.advisory",
  label: "Advisory mode is on: remediation is refused",
  tooltip:
    "Listing proposals and a dry run still work. Running one is refused until you run nimbus incident advisory off at the terminal.",
  iconId: "info",
};

/**
 * True only when the Gateway says advisory mode is on. Anything else — off, no
 * remediation service, a failure, an older Gateway — is false: unknown claims
 * nothing. Never rejects; logs a token, never the message.
 */
export async function readAdvisory(
  c: AdvisoryClientLike,
  latch: UnsupportedLatch,
  log: Logger,
): Promise<boolean> {
  if (latch.get(ADVISORY_METHOD) !== undefined) return false;
  try {
    return (await c.incidentAdvisory()).advisory === true;
  } catch (e) {
    if (isMethodNotFound(e)) {
      latch.set(ADVISORY_METHOD, "This Gateway does not report advisory mode.");
      log.debug(`${ADVISORY_METHOD}: the Gateway has no such method`);
      return false;
    }
    log.debug(`${ADVISORY_METHOD}: not read (${rpcDataToken(e) ?? "no token"})`);
    return false;
  }
}
