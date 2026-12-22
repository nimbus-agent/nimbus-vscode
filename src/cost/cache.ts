import type { CostWhyResult } from "@nimbus-dev/client";
import { jsonRpcErrorCode } from "@nimbus-dev/client";
import {
  backedOff,
  createKeyedReads,
  freshAnswer,
  type KeyedEntry,
  type KeyedFence,
} from "../keyed-reads.js";
import { errMsg, type Logger } from "../logging.js";
import { plainLine } from "../markdown-text.js";
import { isMethodNotFound, type UnsupportedLatch } from "../rpc-errors.js";
import {
  COST_FORBIDDEN,
  COST_FORBIDDEN_TOKEN,
  COST_UNSUPPORTED,
  COST_WHY_METHOD,
  type CostClientLike,
  type CostPeriod,
  costErrorToken,
} from "./client.js";

// `cost.why` per target and period: a 30-minute TTL (cost lines arrive at most
// daily, but a sync can land mid-day), one read in flight per key, a 30 s
// failure backoff per key, at most 50 keys. A `-32602` (no cost line or rule
// names the target) is an answer, cached for the TTL. Pure. Nothing the Gateway
// returns is logged above debug.

export const COST_TTL_MS = 1_800_000;
export const COST_BACKOFF_MS = 30_000;
export const COST_MAX_KEYS = 50;

export type CostRead =
  | { kind: "ok"; result: CostWhyResult; at: number }
  | { kind: "unknown-target" }
  | { kind: "unsupported"; message: string }
  | { kind: "disconnected" }
  | { kind: "failed"; message: string };

export interface CostGetOptions {
  /** An explicit Retry or palette run. */
  ignoreBackoff?: true;
  /** A palette read: a `-32602` or a failure is not stored, so a typo cannot evict a panel key. */
  uncached?: true;
}

export interface CostCache {
  /** Never rejects. */
  get(target: string, period: CostPeriod, opts?: CostGetOptions): Promise<CostRead>;
  /** Forgets every key and deletes the `cost.why` latch. */
  clear(): void;
  /** Fires after a read stores an answer (a report, an empty one, or an unknown target). */
  onDidFill(listener: () => void): { dispose(): void };
}

export interface CostCacheDeps {
  client(): CostClientLike | undefined;
  latch: UnsupportedLatch;
  log: Logger;
  now(): number;
}

type Answer =
  | { kind: "ok"; result: CostWhyResult; at: number }
  | { kind: "unknown-target"; at: number };

const keyOf = (target: string, period: CostPeriod): string => `${period}\u0000${target}`;

const toRead = (a: Answer): CostRead =>
  a.kind === "ok" ? { kind: "ok", result: a.result, at: a.at } : { kind: "unknown-target" };

export function createCostCache(deps: CostCacheDeps): CostCache {
  const reads = createKeyedReads<Answer, CostRead>(COST_MAX_KEYS);
  const listeners = new Set<() => void>();

  const fire = (): void => {
    for (const l of new Set(listeners)) l();
  };

  /** One Gateway read, classified. `answer` is set for what may be stored. */
  const readOnce = async (
    client: CostClientLike,
    target: string,
    period: CostPeriod,
    fence: KeyedFence,
  ): Promise<{ read: CostRead; answer?: Answer }> => {
    try {
      const result = await client.costWhy({ target, period });
      const at = deps.now();
      return { read: { kind: "ok", result, at }, answer: { kind: "ok", result, at } };
    } catch (err) {
      if (isMethodNotFound(err)) {
        deps.log.info("cost: the Gateway has no cost.why. Not asking again until reconnect.");
        if (fence.current()) deps.latch.set(COST_WHY_METHOD, COST_UNSUPPORTED);
        return { read: { kind: "unsupported", message: COST_UNSUPPORTED } };
      }
      if (costErrorToken(err) === COST_FORBIDDEN_TOKEN) {
        deps.log.info(
          "cost: the Gateway refuses cost reads from the editor. Not asking again until reconnect.",
        );
        if (fence.current()) deps.latch.set(COST_WHY_METHOD, COST_FORBIDDEN);
        return { read: { kind: "unsupported", message: COST_FORBIDDEN } };
      }
      if (jsonRpcErrorCode(err) === -32602) {
        // Its message lists every product and service the Gateway knows: debug only.
        deps.log.debug(`cost.why has no cost for "${plainLine(target, 64)}": ${errMsg(err)}`);
        return {
          read: { kind: "unknown-target" },
          answer: { kind: "unknown-target", at: deps.now() },
        };
      }
      deps.log.warn(`cost read failed: ${errMsg(err)}`);
      return { read: { kind: "failed", message: errMsg(err) } };
    }
  };

  const store = (key: string, answer: Answer): void => {
    const e = reads.touch(key);
    e.stored = answer;
    delete e.failure;
    fire();
  };

  const getUncached = async (
    client: CostClientLike,
    target: string,
    period: CostPeriod,
  ): Promise<CostRead> => {
    const key = keyOf(target, period);
    const hit = freshAnswer(reads.peek(key), deps.now(), COST_TTL_MS);
    if (hit !== undefined) return toRead(hit);
    const fence = reads.fence(key, {});
    const { read, answer } = await readOnce(client, target, period, fence);
    if (!fence.current()) {
      return await get(target, period, { uncached: true, ignoreBackoff: true });
    }
    if (answer?.kind === "ok") store(key, answer);
    return read;
  };

  /** A read for a cached key: what it stores, and the failure it backs off from. */
  const readInto = async (
    client: CostClientLike,
    target: string,
    period: CostPeriod,
    e: KeyedEntry<Answer, CostRead>,
    fence: KeyedFence,
  ): Promise<CostRead> => {
    const { read, answer } = await readOnce(client, target, period, fence);
    if (!fence.holds()) return read;
    if (answer !== undefined) {
      e.stored = answer;
      delete e.failure;
      fire();
    } else if (read.kind === "failed") {
      e.failure = { read, at: deps.now() };
    }
    return read;
  };

  const get = async (
    target: string,
    period: CostPeriod,
    opts?: CostGetOptions,
  ): Promise<CostRead> => {
    const latched = deps.latch.get(COST_WHY_METHOD);
    if (latched !== undefined) return { kind: "unsupported", message: latched };
    const client = deps.client();
    if (client === undefined) return { kind: "disconnected" };
    if (opts?.uncached === true) return await getUncached(client, target, period);
    const key = keyOf(target, period);
    const e = reads.touch(key);
    const now = deps.now();
    const hit = freshAnswer(e, now, COST_TTL_MS);
    if (hit !== undefined) return toRead(hit);
    const held = opts?.ignoreBackoff === true ? undefined : backedOff(e, now, COST_BACKOFF_MS);
    if (held !== undefined) return held;
    const read = await reads.single(key, e, (fence) => readInto(client, target, period, e, fence));
    // Cleared while it ran (a reconnect or Refresh Services): ask again through
    // whatever is connected now.
    return read ?? (await get(target, period, opts));
  };

  return {
    get,
    clear: () => {
      reads.clear();
      deps.latch.delete(COST_WHY_METHOD);
    },
    onDidFill: (listener) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  };
}
