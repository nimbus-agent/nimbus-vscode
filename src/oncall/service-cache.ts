import type { OncallNowResult } from "@nimbus-dev/client";
import { jsonRpcErrorCode } from "@nimbus-dev/client";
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

interface Entry {
  stored?: { result: OncallNowResult; at: number };
  failure?: { read: OncallRead; at: number };
  inflight?: Promise<OncallRead>;
}

export function createOncallServiceCache(deps: OncallNowCacheDeps): OncallServiceCache {
  let entries = new Map<string, Entry>();
  let epoch = 0;

  /** The entry for `key`, moved to the newest end; the oldest is dropped past the cap. */
  const touch = (key: string): Entry => {
    const e = entries.get(key) ?? {};
    entries.delete(key);
    entries.set(key, e);
    // Oldest first, skipping a read still in flight: it must stay joinable, or
    // a second request for the same service would reach the Gateway. Only
    // in-flight reads can hold the map past the cap, and they settle.
    for (const [k, v] of entries) {
      if (entries.size <= ONCALL_SERVICE_MAX_KEYS) break;
      if (v.inflight === undefined) entries.delete(k);
    }
    return e;
  };

  const fetchOnce = async (
    client: OncallClientLike,
    service: string,
    e: Entry,
    mine: number,
  ): Promise<OncallRead> => {
    const live = (): boolean => mine === epoch && entries.get(service) === e;
    try {
      const result = await client.oncallNow({ service });
      const at = deps.now();
      if (live()) {
        e.stored = { result, at };
        delete e.failure;
      }
      return { kind: "ok", result, at };
    } catch (err) {
      if (isMethodNotFound(err)) {
        deps.log.info("oncall: the Gateway has no oncall.now. Not asking again until reconnect.");
        if (mine === epoch) deps.latch.set(ONCALL_NOW_METHOD, ONCALL_NOW_UNSUPPORTED);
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
      if (live()) e.failure = { read, at: deps.now() };
      return read;
    }
  };

  const get = async (service: string, opts?: { ignoreBackoff?: true }): Promise<OncallRead> => {
    const latched = deps.latch.get(ONCALL_NOW_METHOD);
    if (latched !== undefined) return { kind: "unsupported", message: latched };
    const client = deps.client();
    if (client === undefined) return { kind: "disconnected" };
    const e = touch(service);
    const now = deps.now();
    if (
      e.failure === undefined &&
      e.stored !== undefined &&
      now - e.stored.at < ONCALL_SERVICE_TTL_MS
    ) {
      return { kind: "ok", result: e.stored.result, at: e.stored.at };
    }
    if (
      opts?.ignoreBackoff !== true &&
      e.failure !== undefined &&
      now - e.failure.at < ONCALL_BACKOFF_MS
    ) {
      return e.failure.read;
    }
    if (e.inflight !== undefined) {
      // A joiner checks for a clear too: the read it joined may be the previous Gateway's.
      const joined = epoch;
      const r = await e.inflight;
      return joined === epoch ? r : await get(service, opts);
    }
    const mine = epoch;
    const p = fetchOnce(client, service, e, mine);
    e.inflight = p;
    let read: OncallRead;
    try {
      read = await p;
    } finally {
      if (e.inflight === p) delete e.inflight;
    }
    // Cleared while it ran (a reconnect or Refresh Services): the answer may be
    // the previous Gateway's, so ask again through whatever is connected now.
    return mine === epoch ? read : await get(service, opts);
  };

  return {
    get,
    clear: () => {
      epoch++;
      entries = new Map();
      deps.latch.delete(ONCALL_NOW_METHOD);
    },
  };
}
