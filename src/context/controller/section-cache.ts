// What makes a Gateway-backed signal affordable: one LRU cache and one
// in-flight table per signal, and the epochs that keep an invalidated answer out.

import type { SignalDeps, SignalId, SignalSection, SignalSpec } from "../signals.js";
import type { ContextSnapshot } from "../snapshot.js";

// A cached section, tagged with the path of the snapshot it was collected
// for. The tag — not the cache key's own text — is what invalidatePath
// matches on: a signal's key (e.g. related's, which may be just the
// selected text) does not necessarily mention the path at all.
interface CacheEntry {
  readonly section: SignalSection;
  readonly path: string | undefined;
}

// An in-flight collection, tagged the same way for the same reason, plus the
// invalidation epoch of ITS OWN signal that it started under — see epochOf.
interface FlightEntry {
  readonly promise: Promise<SignalSection>;
  readonly path: string | undefined;
  readonly epoch: number;
}

export interface SectionCache {
  /** The remembered section for this key, if there is one. */
  cached(id: SignalId, key: string): SignalSection | undefined;
  /**
   * The cache/coalesce/remember half, with no opinion about who gets the
   * answer: a Gateway-backed signal posts it later as its own `section`
   * message, a local one rides the first render. Rejects if the collector does.
   */
  resolve(spec: SignalSpec, snapshot: ContextSnapshot): Promise<SignalSection>;
  /** Drop every cached entry collected while the editor was at a matching path. */
  invalidateWhere(matches: (path: string | undefined) => boolean): void;
  invalidateSignal(id: SignalId): void;
  clear(): void;
}

export function createSectionCache(
  signals: readonly SignalSpec[],
  signalDeps: SignalDeps,
  limit: number,
): SectionCache {
  // One cache — and one in-flight table — per signal, so a noisy signal can
  // neither evict a quiet one nor coalesce with it.
  const caches = new Map<SignalId, Map<string, CacheEntry>>();
  const inFlight = new Map<SignalId, Map<string, FlightEntry>>();
  // Bumped by every invalidation path (path/signal/all, and the connection
  // listener's clear). A collection that started under an older epoch must not
  // let its eventual answer land in the cache: the invalidation happened for
  // a reason, and an in-flight promise that predates it does not know that.
  //
  // PER SIGNAL, not one global counter. A single counter made every
  // invalidation everyone's problem: invalidating `git` (which the glue does on
  // each repository event) would refuse to cache, and refuse to coalesce, an
  // in-flight `blame` or `related` too — so under a burst of git events the
  // caches never filled at all, which is the one thing this module exists for.
  const epochs = new Map<SignalId, number>();
  const epochOf = (id: SignalId): number => epochs.get(id) ?? 0;
  const bumpEpoch = (id: SignalId): void => {
    epochs.set(id, epochOf(id) + 1);
  };
  // Every signal we could possibly hold state for: the configured specs plus
  // anything already in the tables, so a bump-everything cannot miss a key.
  const allSignalIds = (): SignalId[] => [
    ...new Set<SignalId>([
      ...signals.map((s) => s.id),
      ...caches.keys(),
      ...inFlight.keys(),
      ...epochs.keys(),
    ]),
  ];

  const cacheFor = (id: SignalId): Map<string, CacheEntry> => {
    const existing = caches.get(id);
    if (existing !== undefined) return existing;
    const fresh = new Map<string, CacheEntry>();
    caches.set(id, fresh);
    return fresh;
  };

  const flightFor = (id: SignalId): Map<string, FlightEntry> => {
    const existing = inFlight.get(id);
    if (existing !== undefined) return existing;
    const fresh = new Map<string, FlightEntry>();
    inFlight.set(id, fresh);
    return fresh;
  };

  const remember = (id: SignalId, key: string, entry: CacheEntry): void => {
    const cache = cacheFor(id);
    cache.delete(key);
    cache.set(key, entry);
    // Insertion order is LRU order here: re-setting moves an entry to the end,
    // so the first key is always the least recently written.
    while (cache.size > limit) {
      const oldest = cache.keys().next();
      if (oldest.done === true) break;
      cache.delete(oldest.value);
    }
  };

  // Bumps the epoch and drops every entry `matches` accepts, from both the
  // cache and the in-flight table. Dropping from `inFlight` alone would not
  // be enough: a promise already captured by a `resolve` that is mid-await
  // survives the drop and would otherwise still call `remember` when it
  // resolves — the epoch check in `resolve` is what catches that case.
  const invalidateWhere = (matches: (path: string | undefined) => boolean): void => {
    // Every signal: this path (invalidatePath / invalidateAll / a connection
    // state change) touches all of their caches, so all of their epochs move.
    for (const id of allSignalIds()) bumpEpoch(id);
    // Iterated live, not over a copy: a Map iterator is defined to tolerate
    // deleting the entry it is standing on (and any it has already passed),
    // and `matches` is a pure predicate that inserts nothing, so there is no
    // entry a snapshot would have protected.
    for (const cache of caches.values()) {
      for (const [key, entry] of cache.entries()) {
        if (matches(entry.path)) cache.delete(key);
      }
    }
    for (const flight of inFlight.values()) {
      for (const [key, entry] of flight.entries()) {
        if (matches(entry.path)) flight.delete(key);
      }
    }
  };

  const resolve = async (spec: SignalSpec, snapshot: ContextSnapshot): Promise<SignalSection> => {
    const key = spec.cacheKey(snapshot);
    const path = snapshot.path;
    const epochAtStart = epochOf(spec.id);
    // Hoisted above the try so the `finally` below can identify — and only
    // remove — the in-flight entry THIS call created or reused.
    let pending: Promise<SignalSection> | undefined;
    try {
      if (key !== undefined) {
        const existing = flightFor(spec.id).get(key);
        // Only reuse an entry from the CURRENT epoch of this signal. One that
        // predates an invalidation is normally already gone (invalidateWhere
        // deletes matching entries), but this is the belt to that suspenders.
        if (existing?.epoch === epochAtStart) pending = existing.promise;
      }
      if (pending === undefined) {
        // Called INSIDE the try on purpose. A collector that throws
        // synchronously would otherwise escape before the cleanup below, so its
        // in-flight entry would survive forever and every later collection for
        // the same key would await a promise that can only reject. A local
        // collector answers synchronously; Promise.resolve lifts that answer and
        // hands a Gateway collector's own promise back unchanged.
        pending = Promise.resolve(spec.collect(snapshot, signalDeps));
        if (key !== undefined) {
          flightFor(spec.id).set(key, { promise: pending, path, epoch: epochAtStart });
        }
      }
      const section = await pending;
      // Worth remembering only if nothing invalidated THIS SIGNAL's key while
      // the collection was in flight, and the answer is not a transient error a
      // collector recovered from — the two Gateway collectors resolve rather
      // than reject on a dropped RPC, so a caught hiccup must not pin itself
      // into the cache as if it were a real answer.
      if (key !== undefined && epochOf(spec.id) === epochAtStart && section.transient !== true) {
        remember(spec.id, key, { section, path });
      }
      return section;
    } finally {
      if (key !== undefined) {
        const current = flightFor(spec.id).get(key);
        // Only delete OUR entry: a newer collection may already have replaced
        // it (e.g. an invalidation removed this one and a fresh collection is
        // already running), and this cleanup must not clobber that one.
        if (current !== undefined && current.promise === pending) flightFor(spec.id).delete(key);
      }
    }
  };

  return {
    cached: (id, key) => cacheFor(id).get(key)?.section,
    resolve,
    invalidateWhere,
    invalidateSignal(id) {
      // Only this signal's epoch: the whole point of keeping them apart.
      bumpEpoch(id);
      cacheFor(id).clear();
      flightFor(id).clear();
    },
    clear() {
      caches.clear();
      inFlight.clear();
      epochs.clear();
    },
  };
}
