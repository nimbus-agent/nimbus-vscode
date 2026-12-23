import type { DepsAuditHistoryParams, DepsAuditHistoryResult } from "@nimbus-dev/client";
import { isMethodNotFound, rpcDataToken } from "../rpc-errors.js";

// The package-history seam: `deps.auditHistory` and nothing else. A local-index
// read that reaches no model and writes nothing, so it sits outside the
// pre-flight gate. Pure, no `vscode`.

export interface DepsClientLike {
  depsAuditHistory(params: DepsAuditHistoryParams): Promise<DepsAuditHistoryResult>;
}

export const DEPS_HISTORY_METHOD = "deps.auditHistory";
export const DEPS_UNSUPPORTED =
  "This Gateway has no package history — update the Nimbus Gateway (12.12.0 or later).";
export const DEPS_FORBIDDEN = "The Gateway refuses package history reads from the editor.";

/** The sentence for a refusal that lasts until a reconnect; undefined for any other failure. */
export function depsRefusal(e: unknown): string | undefined {
  if (rpcDataToken(e) === "ERR_DEPS_FORBIDDEN_CLIENT") return DEPS_FORBIDDEN;
  return isMethodNotFound(e) ? DEPS_UNSUPPORTED : undefined;
}
