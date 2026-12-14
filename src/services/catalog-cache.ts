import type { ServiceView } from "@nimbus-dev/client";
import { errMsg, type Logger } from "../logging.js";
import { createEmitter } from "../sidebar/tree-view.js";
import type { DisposableLike } from "../vscode-shim.js";
import type { ServicesClientLike } from "./client.js";

const CATALOG_TTL_MS = 5 * 60_000;

export type CatalogRead = { services: readonly ServiceView[]; truncated: boolean };
export type CatalogResult =
  | { kind: "ok"; read: CatalogRead }
  | { kind: "disconnected" }
  | { kind: "failed"; message: string };

export interface CatalogCache {
  /** Never rejects. */
  get(): Promise<CatalogResult>;
  /** Synchronous: the fresh read, or undefined if stale or never read. */
  peek(): CatalogRead | undefined;
  clear(): void;
  /** Fired after each successful read. */
  onDidFill(listener: () => void): DisposableLike;
}

export interface CacheDeps {
  client(): ServicesClientLike | undefined;
  now(): number;
  log: Logger;
}

export function createCatalogCache(deps: CacheDeps): CatalogCache {
  let entry: { read: CatalogRead; at: number } | undefined;
  let inflight: Promise<CatalogResult> | undefined;
  let epoch = 0;
  const filled = createEmitter<undefined>();

  const fresh = (): CatalogRead | undefined =>
    entry !== undefined && deps.now() - entry.at < CATALOG_TTL_MS ? entry.read : undefined;

  const fetchOnce = async (client: ServicesClientLike): Promise<CatalogResult> => {
    const mine = epoch;
    try {
      const r = await client.servicesList({ limit: 1000 });
      const read: CatalogRead = { services: r.services, truncated: r.matched > r.services.length };
      if (mine === epoch) entry = { read, at: deps.now() };
      filled.fire(undefined);
      return { kind: "ok", read };
    } catch (e) {
      deps.log.debug(`services catalog read failed: ${errMsg(e)}`);
      return { kind: "failed", message: errMsg(e) };
    } finally {
      if (mine === epoch) inflight = undefined;
    }
  };

  return {
    get: async () => {
      const hit = fresh();
      if (hit !== undefined) return { kind: "ok", read: hit };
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
    },
    onDidFill: (listener) => filled.event(listener),
  };
}
