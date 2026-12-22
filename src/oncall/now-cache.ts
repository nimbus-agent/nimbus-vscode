import type { OncallNowParams, OncallNowResult } from "@nimbus-dev/client";
import { jsonRpcErrorCode } from "@nimbus-dev/client";
import { errMsg, type Logger } from "../logging.js";
import { type Attempt, createReadSlot } from "../read-slot.js";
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
  const slot = createReadSlot<OncallNowResult, OncallRead>();

  const fetchOnce = async (
    client: OncallClientLike,
    attempt: Attempt<OncallNowResult, OncallRead>,
  ): Promise<OncallRead> => {
    try {
      const result = await client.oncallNow();
      const at = deps.now();
      attempt.succeeded(result, at);
      return { kind: "ok", result, at };
    } catch (e) {
      if (isMethodNotFound(e)) {
        deps.log.info("oncall: the Gateway has no oncall.now. Not asking again until reconnect.");
        if (attempt.current()) deps.latch.set(ONCALL_NOW_METHOD, ONCALL_NOW_UNSUPPORTED);
        return { kind: "unsupported", message: ONCALL_NOW_UNSUPPORTED };
      }
      deps.log.warn(`oncall read failed: ${errMsg(e)}`);
      const read: OncallRead = {
        kind: "failed",
        message: errMsg(e),
        code: jsonRpcErrorCode(e) ?? undefined,
      };
      attempt.failed(read, deps.now());
      return read;
    }
  };

  return {
    get: async (opts) => {
      const latched = deps.latch.get(ONCALL_NOW_METHOD);
      if (latched !== undefined) return { kind: "unsupported", message: latched };
      // A failure is always newer than the stored read (a success clears it),
      // so the stored read is reused only when no refresh has failed since.
      const failure = slot.failure();
      const stored = slot.stored();
      if (failure === undefined && stored !== undefined && deps.now() - stored.at < opts.maxAgeMs) {
        return { kind: "ok", result: stored.value, at: stored.at };
      }
      if (
        opts.ignoreBackoff !== true &&
        failure !== undefined &&
        deps.now() - failure.at < ONCALL_BACKOFF_MS
      ) {
        return failure.read;
      }
      const inflight = slot.inflight();
      if (inflight !== undefined) return await inflight;
      const client = deps.client();
      if (client === undefined) return { kind: "disconnected" };
      return await slot.run((attempt) => fetchOnce(client, attempt));
    },
    lastGood: () => {
      const stored = slot.stored();
      return stored === undefined ? undefined : { result: stored.value, at: stored.at };
    },
    clear: () => {
      slot.clear();
      deps.latch.delete(ONCALL_NOW_METHOD);
    },
  };
}
