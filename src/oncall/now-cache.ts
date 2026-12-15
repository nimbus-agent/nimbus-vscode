import type { OncallNowParams, OncallNowResult } from "@nimbus-dev/client";
import { jsonRpcErrorCode } from "@nimbus-dev/client";
import { errMsg, type Logger } from "../logging.js";
import { isMethodNotFound, type UnsupportedLatch } from "../rpc-errors.js";

// One `oncallNow()` read at a time per connection: a caller-chosen maximum age,
// in-flight coalescing, an epoch fence, a 30 s failure backoff, a latch for a
// Gateway without the method, and the last good read for the chip's stale state.
// Pure. The result is never logged: it names a person.

export const ONCALL_NOW_METHOD = "oncall.now";
/** How long the chip keeps showing the last good read after a failure. */
export const ONCALL_STALE_MS = 3_600_000;
export const ONCALL_BACKOFF_MS = 30_000;
export const ONCALL_NOW_UNSUPPORTED =
  "This Gateway has no on-call view — update the Nimbus Gateway (10.51 or later), or it was started without a local index.";

export interface OncallClientLike {
  oncallNow(params?: OncallNowParams): Promise<OncallNowResult>;
}

export type OncallRead =
  | { kind: "ok"; result: OncallNowResult; at: number }
  | { kind: "disconnected" }
  | { kind: "unsupported"; message: string }
  | { kind: "failed"; message: string; code: number | undefined };

export interface OncallNowCache {
  /**
   * Never rejects. A stored read younger than `maxAgeMs` is returned; otherwise
   * a read starts, or joins one in flight. `ignoreBackoff` skips the failure
   * backoff, not a latched `unsupported` and not an in-flight read.
   */
  get(opts: { maxAgeMs: number; ignoreBackoff?: true }): Promise<OncallRead>;
  lastGood(): { result: OncallNowResult; at: number } | undefined;
  /** Forgets everything, including this method's latch (no other). */
  clear(): void;
}

export interface OncallNowCacheDeps {
  client(): OncallClientLike | undefined;
  now(): number;
  log: Logger;
  latch: UnsupportedLatch;
}

export function createOncallNowCache(deps: OncallNowCacheDeps): OncallNowCache {
  let entry: { result: OncallNowResult; at: number } | undefined;
  let good: { result: OncallNowResult; at: number } | undefined;
  let inflight: Promise<OncallRead> | undefined;
  let failure: { result: OncallRead; at: number } | undefined;
  let epoch = 0;
  // A completed read is applied only if it started after the last one applied.
  let started = 0;
  let applied = 0;
  const mayApply = (mine: number, seq: number): boolean => {
    if (mine !== epoch || seq <= applied) return false;
    applied = seq;
    return true;
  };

  const fetchOnce = async (client: OncallClientLike): Promise<OncallRead> => {
    const mine = epoch;
    const seq = ++started;
    try {
      const result = await client.oncallNow();
      const at = deps.now();
      if (mayApply(mine, seq)) {
        entry = { result, at };
        good = { result, at };
        failure = undefined;
      }
      return { kind: "ok", result, at };
    } catch (e) {
      if (isMethodNotFound(e)) {
        deps.log.info("oncall: the Gateway has no oncall.now. Not asking again until reconnect.");
        if (mine === epoch) deps.latch.set(ONCALL_NOW_METHOD, ONCALL_NOW_UNSUPPORTED);
        return { kind: "unsupported", message: ONCALL_NOW_UNSUPPORTED };
      }
      deps.log.warn(`oncall read failed: ${errMsg(e)}`);
      const read: OncallRead = {
        kind: "failed",
        message: errMsg(e),
        code: jsonRpcErrorCode(e) ?? undefined,
      };
      if (mayApply(mine, seq)) failure = { result: read, at: deps.now() };
      return read;
    }
  };

  return {
    get: async (opts) => {
      const latched = deps.latch.get(ONCALL_NOW_METHOD);
      if (latched !== undefined) return { kind: "unsupported", message: latched };
      // A failure is always newer than the stored read (a success clears it),
      // so the stored read is reused only when no refresh has failed since.
      if (failure === undefined && entry !== undefined && deps.now() - entry.at < opts.maxAgeMs) {
        return { kind: "ok", result: entry.result, at: entry.at };
      }
      if (
        opts.ignoreBackoff !== true &&
        failure !== undefined &&
        deps.now() - failure.at < ONCALL_BACKOFF_MS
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
      deps.latch.delete(ONCALL_NOW_METHOD);
    },
  };
}
