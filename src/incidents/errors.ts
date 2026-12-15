import { jsonRpcErrorCode } from "@nimbus-dev/client";
import type { Logger } from "../logging.js";
import { errMsg } from "../logging.js";
import { oneLine } from "../markdown-text.js";
import { isMethodNotFound, rpcErrorToken, type UnsupportedLatch } from "../rpc-errors.js";

// Pure: maps an incident.* failure to a user-facing kind. No `vscode`.

export const INCIDENT_METHODS = [
  "incident.list",
  "incident.get",
  "incident.timeline",
  "incident.findings",
] as const;
export type IncidentMethod = (typeof INCIDENT_METHODS)[number];

export const INCIDENTS_UNSUPPORTED =
  "This Gateway has no incident records — update the Nimbus Gateway (12.1 or later).";
export const INCIDENTS_FORBIDDEN =
  "This Gateway does not serve incident records to the editor — update the Nimbus Gateway (12.1 or later).";
export const TIMELINE_NOT_FOUND =
  "No record is stored for this incident any more (the Gateway prunes old records). Refresh the Incidents view.";

export type IncidentFailure =
  | { kind: "unsupported"; message: string }
  | { kind: "notFound"; message: string }
  | { kind: "invalid"; message: string }
  | { kind: "failed"; message: string };

export function classifyIncidentError(
  e: unknown,
  method: IncidentMethod,
  latch: UnsupportedLatch,
  log: Logger,
): IncidentFailure {
  const code = jsonRpcErrorCode(e);
  const token = rpcErrorToken(e);
  if (isMethodNotFound(e)) {
    latch.set(method, INCIDENTS_UNSUPPORTED);
    log.info(`${method}: the Gateway has no such method`);
    return { kind: "unsupported", message: INCIDENTS_UNSUPPORTED };
  }
  if (code === -32000 && token === "ERR_INCIDENT_FORBIDDEN_CLIENT") {
    for (const m of INCIDENT_METHODS) latch.set(m, INCIDENTS_FORBIDDEN);
    log.info(`${method}: the Gateway refuses incident reads from this client`);
    return { kind: "unsupported", message: INCIDENTS_FORBIDDEN };
  }
  if (code === -32602) {
    if (token === "ERR_INCIDENT_NOT_FOUND") {
      log.debug(`${method}: incident record not found (${token})`);
      return { kind: "notFound", message: TIMELINE_NOT_FOUND };
    }
    const message = oneLine(errMsg(e));
    log.debug(`${method}: invalid params (${token ?? "no token"})`);
    return { kind: "invalid", message };
  }
  const message = oneLine(errMsg(e));
  log.warn(`${method} failed: ${message}`);
  return { kind: "failed", message };
}

export function latchedIncident(
  method: IncidentMethod,
  latch: UnsupportedLatch,
): string | undefined {
  return latch.get(method);
}
