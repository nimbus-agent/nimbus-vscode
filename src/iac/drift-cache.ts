import type { IacDriftFinding, IacDriftLatestResult } from "@nimbus-dev/client";
import { jsonRpcErrorCode } from "@nimbus-dev/client";
import { errMsg, type Logger } from "../logging.js";
import { type Attempt, createReadSlot } from "../read-slot.js";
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
  type Findings = readonly IacDriftFinding[];
  const slot = createReadSlot<Findings, IacDriftRead>();

  const fetchOnce = async (
    client: IacClientLike,
    attempt: Attempt<Findings, IacDriftRead>,
  ): Promise<IacDriftRead> => {
    try {
      const r = await client.iacDriftLatest();
      attempt.succeeded(r.findings, deps.now());
      return { kind: "ok", findings: r.findings };
    } catch (e) {
      const text = unsupportedText(e);
      if (text !== undefined) {
        deps.log.info(`iac drift: ${text} Not asking again until reconnect.`);
        if (attempt.current()) deps.latch.set(METHOD, text);
        return { kind: "unsupported", message: text };
      }
      deps.log.warn(`iac drift read failed: ${errMsg(e)}`);
      const result: IacDriftRead = { kind: "failed", message: errMsg(e) };
      attempt.failed(result, deps.now());
      return result;
    }
  };

  return {
    get: async (opts) => {
      const latched = deps.latch.get(METHOD);
      if (latched !== undefined) return { kind: "unsupported", message: latched };
      const forced = opts?.fresh === true;
      if (!forced) {
        const stored = slot.stored();
        if (stored !== undefined && deps.now() - stored.at < TTL_MS) {
          return { kind: "ok", findings: stored.value };
        }
        const failure = slot.failure();
        if (failure !== undefined && deps.now() - failure.at < FAILURE_BACKOFF_MS) {
          return failure.read;
        }
        const inflight = slot.inflight();
        if (inflight !== undefined) return await inflight;
      }
      const client = deps.client();
      if (client === undefined) return { kind: "disconnected" };
      return await slot.run((attempt) => fetchOnce(client, attempt));
    },
    clear: () => {
      slot.clear();
      deps.latch.delete(METHOD);
    },
  };
}
