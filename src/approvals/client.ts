import type { ApprovalsGetResult, ApprovalsListResult } from "@nimbus-dev/client";
import { jsonRpcErrorData } from "@nimbus-dev/client";
import { isMethodNotFound, rpcErrorToken } from "../rpc-errors.js";

// The approvals queue's seam: the two reads and nothing else. Approving and
// declining stay at the terminal (the Gateway refuses both to an editor), so
// this module never names them. Pure, no `vscode`.

export interface ApprovalsClientLike {
  approvalsList(): Promise<ApprovalsListResult>;
  approvalsGet(id: string): Promise<ApprovalsGetResult>;
}

export const APPROVALS_LIST_METHOD = "approvals.list";
export const APPROVALS_UNSUPPORTED =
  "This Gateway has no approvals queue — update the Nimbus Gateway.";
export const APPROVALS_FORBIDDEN = "The Gateway refused to show the approvals queue to the editor.";

/**
 * A capture error's `ERR_*` token. The Gateway sends it as JSON-RPC code -32001
 * with the token in the error's `data.code`, so that is read first.
 */
export function approvalsErrorToken(e: unknown): string | undefined {
  const data = jsonRpcErrorData(e);
  if (typeof data === "object" && data !== null) {
    const code: unknown = (data as { code?: unknown }).code;
    if (typeof code === "string" && code.startsWith("ERR_")) return code;
  }
  return rpcErrorToken(e);
}

export function classifyApprovalsError(e: unknown): "unsupported" | "forbidden" | "failed" {
  if (isMethodNotFound(e)) return "unsupported";
  if (approvalsErrorToken(e) === "ERR_CAPTURE_FORBIDDEN_CLIENT") return "forbidden";
  return "failed";
}
