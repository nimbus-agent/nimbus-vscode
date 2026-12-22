import type { OncallNowResult } from "@nimbus-dev/client";
import { jsonRpcErrorCode } from "@nimbus-dev/client";
import {
  backedOff,
  createKeyedReads,
  freshAnswer,
  type KeyedEntry,
  type KeyedFence,
} from "../keyed-reads.js";
import { errMsg } from "../logging.js";
import { plainLine } from "../markdown-text.js";
import { isMethodNotFound } from "../rpc-errors.js";
import {
  ONCALL_BACKOFF_MS,
  ONCALL_NOW_METHOD,
  ONCALL_NOW_UNSUPPORTED,
  type OncallClientLike,
  type OncallNowCacheDeps,
  type OncallRead,
} from "./now-cache.js";

// `oncall.now({ service })`, one entry per service string sent: a 5-minute
// TTL, one read in flight per key, a 30 s failure backoff per key, at most 50
// keys. It shares the chip cache's latch, so the two must be cleared together.
// Pure. The result is never logged: it names people.

export const ONCALL_SERVICE_TTL_MS = 300_000;
export const ONCALL_SERVICE_MAX_KEYS = 50;

export interface OncallServiceCache {
  /** Never rejects. Keyed by the exact string sent. `ignoreBackoff` is for an explicit Retry. */
  get(service: string, opts?: { ignoreBackoff?: true }): Promise<OncallRead>;
  /** Forgets every key and deletes the ONCALL_NOW_METHOD latch. */
  clear(): void;
}

type ServiceEntry = KeyedEntry<{ result: OncallNowResult; at: number }, OncallRead>;

export function createOncallServiceCache(deps: OncallNowCacheDeps): OncallServiceCache {
  const reads = createKeyedReads<{ result: OncallNowResult; at: number }, OncallRead>(
    ONCALL_SERVICE_MAX_KEYS,
  );

  const fetchOnce = async (
    client: OncallClientLike,
    service: string,
    e: ServiceEntry,
    fence: KeyedFence,
  ): Promise<OncallRead> => {
    try {
      const result = await client.oncallNow({ service });
      const at = deps.now();
      if (fence.holds()) {
        e.stored = { result, at };
        delete e.failure;
      }
      return { kind: "ok", result, at };
    } catch (err) {
      if (isMethodNotFound(err)) {
        deps.log.info("oncall: the Gateway has no oncall.now. Not asking again until reconnect.");
        if (fence.current()) deps.latch.set(ONCALL_NOW_METHOD, ONCALL_NOW_UNSUPPORTED);
        return { kind: "unsupported", message: ONCALL_NOW_UNSUPPORTED };
      }
      const code = jsonRpcErrorCode(err) ?? undefined;
      if (code === -32602) {
        // The term is the editor's own, so a refusal is a bug worth a log line.
        deps.log.warn(`oncall.now rejected "${plainLine(service, 60)}": ${errMsg(err)}`);
      } else {
        deps.log.warn(`oncall read failed: ${errMsg(err)}`);
      }
      const read: OncallRead = { kind: "failed", message: errMsg(err), code };
      if (fence.holds()) e.failure = { read, at: deps.now() };
      return read;
    }
  };

  const get = async (service: string, opts?: { ignoreBackoff?: true }): Promise<OncallRead> => {
    const latched = deps.latch.get(ONCALL_NOW_METHOD);
    if (latched !== undefined) return { kind: "unsupported", message: latched };
    const client = deps.client();
    if (client === undefined) return { kind: "disconnected" };
    const e = reads.touch(service);
    const now = deps.now();
    const hit = freshAnswer(e, now, ONCALL_SERVICE_TTL_MS);
    if (hit !== undefined) return { kind: "ok", result: hit.result, at: hit.at };
    const held = opts?.ignoreBackoff === true ? undefined : backedOff(e, now, ONCALL_BACKOFF_MS);
    if (held !== undefined) return held;
    const read = await reads.single(service, e, (fence) => fetchOnce(client, service, e, fence));
    // Cleared while it ran (a reconnect or Refresh Services): ask again through
    // whatever is connected now.
    return read ?? (await get(service, opts));
  };

  return {
    get,
    clear: () => {
      reads.clear();
      deps.latch.delete(ONCALL_NOW_METHOD);
    },
  };
}
