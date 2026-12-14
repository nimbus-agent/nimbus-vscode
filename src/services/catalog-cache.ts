import { jsonRpcErrorCode, type ServiceView } from "@nimbus-dev/client";
import { errMsg, type Logger } from "../logging.js";
import { createEmitter } from "../sidebar/tree-view.js";
import type { DisposableLike } from "../vscode-shim.js";
import type { ServicesClientLike } from "./client.js";

const CATALOG_TTL_MS = 5 * 60_000;
/** How long a failed read is answered from memory before the next call. */
export const CATALOG_FAILURE_BACKOFF_MS = 30_000;

export type CatalogRead = { services: readonly ServiceView[]; truncated: boolean };
export type CatalogResult =
  | { kind: "ok"; read: CatalogRead }
  | { kind: "disconnected" }
  /** The Gateway has no `services.list` (an older one); held until `clear()`. */
  | { kind: "unsupported" }
  | { kind: "failed"; message: string };

export interface CatalogCache {
  /** Never rejects. */
  get(): Promise<CatalogResult>;
  /** Synchronous: the fresh read, or undefined if stale, never read, or unsupported. */
  peek(): CatalogRead | undefined;
  /** Forgets the read, the unsupported latch and the failure backoff. */
  clear(): void;
  /** Fired after each successful read. */
  onDidFill(listener: () => void): DisposableLike;
}

export interface CacheDeps {
  client(): ServicesClientLike | undefined;
  now(): number;
  log: Logger;
}

/** JSON-RPC "method not found": a Gateway that predates `services.list`. */
function isMethodNotFound(e: unknown): boolean {
  return jsonRpcErrorCode(e) === -32601;
}

export function createCatalogCache(deps: CacheDeps): CatalogCache {
  let entry: { read: CatalogRead; at: number } | undefined;
  let inflight: Promise<CatalogResult> | undefined;
  let unsupported = false;
  let failure: { result: CatalogResult; at: number } | undefined;
  let epoch = 0;
  const filled = createEmitter<undefined>();

  const fresh = (): CatalogRead | undefined =>
    entry !== undefined && deps.now() - entry.at < CATALOG_TTL_MS ? entry.read : undefined;

  const fetchOnce = async (client: ServicesClientLike): Promise<CatalogResult> => {
    const mine = epoch;
    try {
      const r = await client.servicesList({ limit: 1000 });
      const read: CatalogRead = { services: r.services, truncated: r.matched > r.services.length };
      if (mine === epoch) {
        entry = { read, at: deps.now() };
        failure = undefined;
      }
      filled.fire(undefined);
      return { kind: "ok", read };
    } catch (e) {
      if (isMethodNotFound(e)) {
        deps.log.info("services catalog: this Gateway has no services.list; not asking again");
        if (mine === epoch) unsupported = true;
        return { kind: "unsupported" };
      }
      deps.log.warn(`services catalog read failed: ${errMsg(e)}`);
      const result: CatalogResult = { kind: "failed", message: errMsg(e) };
      if (mine === epoch) failure = { result, at: deps.now() };
      return result;
    } finally {
      if (mine === epoch) inflight = undefined;
    }
  };

  return {
    get: async () => {
      const hit = fresh();
      if (hit !== undefined) return { kind: "ok", read: hit };
      if (unsupported) return { kind: "unsupported" };
      if (failure !== undefined && deps.now() - failure.at < CATALOG_FAILURE_BACKOFF_MS) {
        return failure.result;
      }
      if (inflight !== undefined) return await inflight;
      const client = deps.client();
      if (client === undefined) return { kind: "disconnected" };
      inflight = fetchOnce(client);
      return await inflight;
    },
    peek: fresh,
    clear: () => {
      epoch++;
      entry = undefined;
      inflight = undefined;
      unsupported = false;
      failure = undefined;
    },
    onDidFill: (listener) => filled.event(listener),
  };
}
