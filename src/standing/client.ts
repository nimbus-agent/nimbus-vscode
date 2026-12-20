import type {
  StandingFiresParams,
  StandingFiresResult,
  StandingListResult,
  StandingShowResult,
  StandingSuggestionsResult,
} from "@nimbus-dev/client";
import { rpcErrorToken } from "../rpc-errors.js";

// The four standing-approval reads, and nothing else: creating, resuming,
// pausing, revoking and dismissing stay at the terminal. All four read the
// Gateway's local database and reach no model, so nothing here passes the
// pre-flight gate. No `vscode`.

export interface StandingClientLike {
  standingList(): Promise<StandingListResult>;
  standingShow(id: string): Promise<StandingShowResult>;
  standingFires(p?: StandingFiresParams): Promise<StandingFiresResult>;
  standingSuggestions(): Promise<StandingSuggestionsResult>;
}

/** One latch key for the namespace: a Gateway without one read has none of them. */
export const STANDING_METHOD = "standing.list";
export const STANDING_UNSUPPORTED =
  "This Gateway has no standing approvals — update the Nimbus Gateway.";
export const STANDING_GONE = "That standing approval is no longer on the Gateway.";
export const STANDING_CONNECTION_CHANGED =
  "The Gateway connection changed while the standing approval was being read. Try again.";

/** The refusals that mean "this rule cannot be read": never retried. */
export const STANDING_GONE_TOKENS: ReadonlySet<string> = new Set([
  "ERR_STANDING_NOT_FOUND",
  "ERR_STANDING_BAD_ID",
]);

/** The `ERR_*` token: the error's `data.code` first, then the usual places. */
export function standingErrorToken(e: unknown): string | undefined {
  if (typeof e === "object" && e !== null) {
    const data: unknown = (e as { data?: unknown }).data;
    if (typeof data === "object" && data !== null) {
      const code: unknown = (data as { code?: unknown }).code;
      if (typeof code === "string" && code.startsWith("ERR_")) return code;
    }
  }
  return rpcErrorToken(e);
}

const RULE_ID = /^sr_[0-9a-f]{16}$/;

/** A rule id the Gateway itself would accept: the only kind put in a terminal line. */
export function isRuleId(id: string): boolean {
  return RULE_ID.test(id);
}
