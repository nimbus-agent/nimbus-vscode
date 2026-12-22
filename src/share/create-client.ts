import type {
  ShareApprovalRequest,
  ShareApprovalRespondParams,
  ShareApprovalRespondResult,
  ShareCallOptions,
  ShareCreateParams,
  ShareCreateResult,
} from "@nimbus-dev/client";
import type { VersionReader } from "../gateway-version.js";
import type { SessionSummary } from "../sidebar/sessions.js";

// The one file that names creating a share and its consent. `share.create`
// signs, stores and writes a share once the owner consents; on 12.13.0 the
// Gateway sends the consent request only to the connection that asked, and
// lets an editor answer only its own. The create waits up to 150 s, past the
// Gateway's 120 s prompt, so an approval is never given after the call gave
// up. Only `create-commands.ts` imports this file;
// `test/unit/egress-choke-point-features.test.ts` checks both. No `vscode`.

export interface ShareCreateClientLike extends VersionReader {
  sessionList(): Promise<{ sessions: SessionSummary[] }>;
  shareCreate(params: ShareCreateParams, opts?: ShareCallOptions): Promise<ShareCreateResult>;
  shareApprovalRespond(params: ShareApprovalRespondParams): Promise<ShareApprovalRespondResult>;
  subscribeShareApprovalRequest(handler: (req: ShareApprovalRequest) => void): {
    dispose(): void;
  };
}

export const CREATE_TIMEOUT_MS = 150_000;

export function createShare(
  c: ShareCreateClientLike,
  params: ShareCreateParams,
): Promise<ShareCreateResult> {
  return c.shareCreate(params, { timeoutMs: CREATE_TIMEOUT_MS });
}

export function answerShare(
  c: ShareCreateClientLike,
  requestId: string,
  approved: boolean,
): Promise<ShareApprovalRespondResult> {
  return c.shareApprovalRespond({ requestId, approved });
}

export function onShareRequest(
  c: ShareCreateClientLike,
  handler: (req: ShareApprovalRequest) => void,
): { dispose(): void } {
  return c.subscribeShareApprovalRequest(handler);
}
