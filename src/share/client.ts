import type {
  ShareCallOptions,
  ShareInboxParams,
  ShareInboxResult,
  ShareListParams,
  ShareListResult,
  ShareVerifyResult,
} from "@nimbus-dev/client";
import { jsonRpcErrorData } from "@nimbus-dev/client";
import { isMethodNotFound, rpcDataToken } from "../rpc-errors.js";

// The signed-share reads the editor makes: the shares this Gateway made, the
// ones peers sent it, and verifying a file's bytes. Creating a share stays at
// the terminal, where the owner sees the redacted preview and approves it. None
// of these reaches a model, so nothing here passes the pre-flight gate. Verify
// takes the file's bytes only, so the Gateway reads no path and fetches no URL.
// No `vscode`.

export interface ShareClientLike {
  shareList(p?: ShareListParams): Promise<ShareListResult>;
  shareInbox(p?: ShareInboxParams): Promise<ShareInboxResult>;
  shareVerify(
    p: { bytesB64: string; input?: never },
    opts?: ShareCallOptions,
  ): Promise<ShareVerifyResult>;
}

/** One latch key for the namespace. */
export const SHARE_METHOD = "share.list";
export const SHARE_DEMO = "Shares are not available on a demo Gateway.";
export const SHARE_UNSUPPORTED = "This Gateway has no signed shares — update the Nimbus Gateway.";

export type ShareFailure = "demo" | "unsupported" | "other";

/** A Gateway error's `ERR_*` token: the error's `data.code` first. */
export const shareErrorToken: (e: unknown) => string | undefined = rpcDataToken;

export function classifyShareError(e: unknown): ShareFailure {
  const data = jsonRpcErrorData(e);
  if (
    typeof data === "object" &&
    data !== null &&
    (data as { kind?: unknown }).kind === "demo_forbidden"
  ) {
    return "demo";
  }
  if (shareErrorToken(e) === "ERR_DEMO_FORBIDDEN") return "demo";
  if (isMethodNotFound(e)) return "unsupported";
  return "other";
}
