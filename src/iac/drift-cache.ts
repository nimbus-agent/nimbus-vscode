import type { IacDriftFinding, IacDriftLatestResult } from "@nimbus-dev/client";
import { jsonRpcErrorCode } from "@nimbus-dev/client";
import { errMsg, type Logger } from "../logging.js";
import { isMethodNotFound, rpcErrorToken, type UnsupportedLatch } from "../rpc-errors.js";

// One `iacDriftLatest()` per connection: 5-minute TTL, in-flight coalescing, an
// epoch fence and a 30 s failure backoff, as the service catalog does. Pure.

const TTL_MS = 5 * 60_000;
const FAILURE_BACKOFF_MS = 30_000;
const METHOD = "iac.driftLatest";

export interface IacClientLike {
  iacDriftLatest(): Promise<IacDriftLatestResult>;
}

export type IacDriftRead =
  | { kind: "ok"; findings: readonly IacDriftFinding[] }
  | { kind: "disconnected" }
  | { kind: "unsupported"; message: string }
  | { kind: "failed"; message: string };

export interface IacDriftCache {
  /** Never rejects. `fresh` skips the TTL and the failure backoff, not a latched `unsupported`. */
  get(opts?: { fresh: true }): Promise<IacDriftRead>;
  /** Forgets the read, the backoff and this method's latch (no other). */
  clear(): void;
}

export interface IacDriftCacheDeps {
  client(): IacClientLike | undefined;
  now(): number;
  log: Logger;
  latch: UnsupportedLatch;
}

function unsupportedText(e: unknown): string | undefined {
  if (isMethodNotFound(e)) return "This Gateway has no IaC drift.";
  if (jsonRpcErrorCode(e) === -32000) {
    const token = rpcErrorToken(e);
    if (token === "ERR_IAC_DRIFT_OWNER_ONLY") {
      return "This Gateway does not serve IaC drift to the editor — update the Nimbus Gateway.";
    }
    if (token === "ERR_IAC_DRIFT_UNAVAILABLE") return "This Gateway has no IaC drift runner.";
  }
  return undefined;
}

export function createIacDriftCache(deps: IacDriftCacheDeps): IacDriftCache {
  let entry: { findings: readonly IacDriftFinding[]; at: number } | undefined;
  let inflight: Promise<IacDriftRead> | undefined;
  let failure: { result: IacDriftRead; at: number } | undefined;
  let epoch = 0;
  // An ordinary and a `fresh` read can overlap in one epoch: a completed read
  // is applied only if it started after the last one applied, so an older read
  // finishing last never overwrites a newer result (or its backoff).
  let started = 0;
  let applied = 0;
  const mayApply = (mine: number, seq: number): boolean => {
    if (mine !== epoch || seq <= applied) return false;
    applied = seq;
    return true;
  };

  const fetchOnce = async (client: IacClientLike): Promise<IacDriftRead> => {
    const mine = epoch;
    const seq = ++started;
    try {
      const r = await client.iacDriftLatest();
      if (mayApply(mine, seq)) {
        entry = { findings: r.findings, at: deps.now() };
        failure = undefined;
      }
      return { kind: "ok", findings: r.findings };
    } catch (e) {
      const text = unsupportedText(e);
      if (text !== undefined) {
        deps.log.info(`iac drift: ${text} Not asking again until reconnect.`);
        if (mine === epoch) deps.latch.set(METHOD, text);
        return { kind: "unsupported", message: text };
      }
      deps.log.warn(`iac drift read failed: ${errMsg(e)}`);
      const result: IacDriftRead = { kind: "failed", message: errMsg(e) };
      if (mayApply(mine, seq)) failure = { result, at: deps.now() };
      return result;
    }
  };

  return {
    get: async (opts) => {
      const latched = deps.latch.get(METHOD);
      if (latched !== undefined) return { kind: "unsupported", message: latched };
      const forced = opts?.fresh === true;
      if (!forced) {
        if (entry !== undefined && deps.now() - entry.at < TTL_MS) {
          return { kind: "ok", findings: entry.findings };
        }
        if (failure !== undefined && deps.now() - failure.at < FAILURE_BACKOFF_MS) {
          return failure.result;
        }
        if (inflight !== undefined) return await inflight;
      }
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
    clear: () => {
      epoch++;
      entry = undefined;
      inflight = undefined;
      failure = undefined;
      deps.latch.delete(METHOD);
    },
  };
}
