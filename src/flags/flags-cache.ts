import type { FlagView } from "@nimbus-dev/client";
import { errMsg } from "../logging.js";
import type { CacheDeps } from "../services/catalog-cache.js";
import { isInvalidParams } from "../services/deploy-check.js";

/** Flags change rarely and a stale hover is harmless; matches the catalog's TTL. */
const FLAGS_TTL_MS = 5 * 60_000;
const FLAGS_LIMIT = 500;

type ByKey = ReadonlyMap<string, readonly FlagView[]>;

export interface FlagsCache {
  /** Flag views keyed by flag key, over the given declared services. Never rejects. */
  forServices(ids: readonly string[]): Promise<ByKey>;
  clear(): void;
}

const EMPTY: ByKey = new Map();

export function createFlagsCache(deps: CacheDeps): FlagsCache {
  const done = new Map<string, { map: ByKey; at: number }>();
  const inflight = new Map<string, Promise<ByKey | undefined>>();
  let epoch = 0;

  const group = (flags: readonly FlagView[]): ByKey => {
    const m = new Map<string, FlagView[]>();
    for (const f of flags) {
      const list = m.get(f.key);
      if (list === undefined) m.set(f.key, [f]);
      else list.push(f);
    }
    return m;
  };

  // Resolves to undefined on a failure that must not be cached.
  const run = async (service: string): Promise<ByKey | undefined> => {
    const client = deps.client();
    if (client === undefined) return undefined;
    const mine = epoch;
    try {
      const r = await client.flagsList({ service, limit: FLAGS_LIMIT });
      const map = r.note === undefined ? group(r.flags) : EMPTY;
      if (mine === epoch) done.set(service, { map, at: deps.now() });
      return map;
    } catch (e) {
      if (isInvalidParams(e)) {
        if (mine === epoch) done.set(service, { map: EMPTY, at: deps.now() });
        return EMPTY;
      }
      deps.log.debug(`flags list failed for ${service}: ${errMsg(e)}`);
      return undefined;
    }
  };

  const one = async (service: string): Promise<ByKey | undefined> => {
    const hit = done.get(service);
    if (hit !== undefined && deps.now() - hit.at < FLAGS_TTL_MS) return hit.map;
    const pending = inflight.get(service);
    if (pending !== undefined) return await pending;
    const p = run(service);
    inflight.set(service, p);
    // Cleanup hangs off the stored promise, so no early return in `run` can
    // leave a settled promise behind. `run` never rejects.
    const mine = epoch;
    void p.then(() => {
      if (mine === epoch && inflight.get(service) === p) inflight.delete(service);
    });
    return await p;
  };

  return {
    forServices: async (ids) => {
      const maps = await Promise.all([...new Set(ids)].map(one));
      const out = new Map<string, FlagView[]>();
      const seen = new Set<string>();
      for (const m of maps) {
        if (m === undefined) continue;
        for (const [key, views] of m) {
          for (const v of views) {
            if (seen.has(v.id)) continue;
            seen.add(v.id);
            const list = out.get(key);
            if (list === undefined) out.set(key, [v]);
            else list.push(v);
          }
        }
      }
      return out;
    },
    clear: () => {
      epoch++;
      done.clear();
      inflight.clear();
    },
  };
}
