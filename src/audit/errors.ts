import { isJsonRpcError } from "@nimbus-dev/client";

import { errMsg } from "../logging.js";

export type AuditVerb = "show approval history" | "show tool calls" | "verify the audit chain";

const METHOD_NOT_FOUND = -32601;

/**
 * The copy for a failed audit read. `transport` is true when the error is not
 * a JSON-RPC reply: a reply proves the transport is alive.
 */
export function describeAuditError(
  err: unknown,
  verb: AuditVerb,
): { text: string; transport: boolean } {
  if (isJsonRpcError(err) && err.code === METHOD_NOT_FOUND) {
    return { text: `Nimbus: this Gateway can't ${verb} — update Nimbus.`, transport: false };
  }
  const raw = errMsg(err);
  let end = raw.length;
  while (end > 0 && raw[end - 1] === ".") end -= 1;
  const message = raw.slice(0, end);
  return { text: `Nimbus: couldn't ${verb}: ${message}.`, transport: !isJsonRpcError(err) };
}
