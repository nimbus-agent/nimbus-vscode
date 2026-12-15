import type { ApprovalProposal } from "@nimbus-dev/client";
import { errMsg, type Logger } from "../logging.js";
import type { UnsupportedLatch } from "../rpc-errors.js";
import {
  APPROVALS_FORBIDDEN,
  APPROVALS_LIST_METHOD,
  APPROVALS_UNSUPPORTED,
  type ApprovalsClientLike,
  classifyApprovalsError,
} from "./client.js";

// One `approvalsList()` read at a time per connection, as the on-call cache
// does: a caller-chosen maximum age, in-flight coalescing, an epoch fence, a
// 30 s failure backoff, a latch for a Gateway that lacks the method or refuses
// the editor, and the last good read. Pure. Agent-written text is never logged.

export const APPROVALS_BACKOFF_MS = 30_000;

export type ApprovalsRead =
  | { kind: "ok"; proposals: ApprovalProposal[]; at: number }
  | { kind: "disconnected" }
  | { kind: "unsupported"; message: string }
  | { kind: "failed"; message: string };

export interface ApprovalsQueueCache {
  /** Never rejects. */
  get(opts: { maxAgeMs: number; ignoreBackoff?: true }): Promise<ApprovalsRead>;
  lastGood(): { proposals: ApprovalProposal[]; at: number } | undefined;
  /** Forgets everything, including this method's latch (no other). */
  clear(): void;
}

export interface ApprovalsQueueCacheDeps {
  client(): ApprovalsClientLike | undefined;
  now(): number;
  log: Logger;
  latch: UnsupportedLatch;
}

export function createApprovalsQueueCache(deps: ApprovalsQueueCacheDeps): ApprovalsQueueCache {
  let entry: { proposals: ApprovalProposal[]; at: number } | undefined;
  let good: { proposals: ApprovalProposal[]; at: number } | undefined;
  let inflight: Promise<ApprovalsRead> | undefined;
  let failure: { result: ApprovalsRead; at: number } | undefined;
  let epoch = 0;
  let started = 0;
  let applied = 0;
  const mayApply = (mine: number, seq: number): boolean => {
    if (mine !== epoch || seq <= applied) return false;
    applied = seq;
    return true;
  };

  const fetchOnce = async (client: ApprovalsClientLike): Promise<ApprovalsRead> => {
    const mine = epoch;
    const seq = ++started;
    try {
      const { proposals } = await client.approvalsList();
      const at = deps.now();
      deps.log.debug(`approvals: ${proposals.length} waiting`);
      if (mayApply(mine, seq)) {
        entry = { proposals, at };
        good = { proposals, at };
        failure = undefined;
      }
      return { kind: "ok", proposals, at };
    } catch (e) {
      const kind = classifyApprovalsError(e);
      if (kind !== "failed") {
        const message = kind === "unsupported" ? APPROVALS_UNSUPPORTED : APPROVALS_FORBIDDEN;
        deps.log.info(`approvals: ${kind}. Not asking again until reconnect.`);
        if (mine === epoch) deps.latch.set(APPROVALS_LIST_METHOD, message);
        return { kind: "unsupported", message };
      }
      deps.log.warn(`approvals read failed: ${errMsg(e)}`);
      const read: ApprovalsRead = { kind: "failed", message: errMsg(e) };
      if (mayApply(mine, seq)) failure = { result: read, at: deps.now() };
      return read;
    }
  };

  return {
    get: async (opts) => {
      const latched = deps.latch.get(APPROVALS_LIST_METHOD);
      if (latched !== undefined) return { kind: "unsupported", message: latched };
      if (failure === undefined && entry !== undefined && deps.now() - entry.at < opts.maxAgeMs) {
        return { kind: "ok", proposals: entry.proposals, at: entry.at };
      }
      if (
        opts.ignoreBackoff !== true &&
        failure !== undefined &&
        deps.now() - failure.at < APPROVALS_BACKOFF_MS
      ) {
        return failure.result;
      }
      if (inflight !== undefined) return await inflight;
      const client = deps.client();
      if (client === undefined) return { kind: "disconnected" };
      const mine = epoch;
      const p = fetchOnce(client);
      inflight = p;
      try {
        return await p;
      } finally {
        if (mine === epoch && inflight === p) inflight = undefined;
      }
    },
    lastGood: () => good,
    clear: () => {
      epoch++;
      entry = undefined;
      good = undefined;
      inflight = undefined;
      failure = undefined;
      deps.latch.delete(APPROVALS_LIST_METHOD);
    },
  };
}
