// Many Gateway reads cached by key: the newest `maxKeys`, one read in flight
// per key, and an answer that a clear() overtook is never handed out. Pure.

export interface KeyedEntry<S, R> {
  stored?: S;
  failure?: { read: R; at: number };
  inflight?: Promise<R>;
}

export interface KeyedFence {
  /** False once clear() ran. */
  current(): boolean;
  /** Also false once the entry was dropped for being the oldest. */
  holds(): boolean;
}

export interface KeyedReads<S, R> {
  peek(key: string): KeyedEntry<S, R> | undefined;
  /** The entry for `key`, moved to the newest end; the oldest idle one is dropped past the cap. */
  touch(key: string): KeyedEntry<S, R>;
  fence(key: string, entry: KeyedEntry<S, R>): KeyedFence;
  /**
   * Joins the entry's read, or starts one with `fetch`. Undefined when clear()
   * ran meanwhile: the answer may be the previous Gateway's, so ask again.
   */
  single(
    key: string,
    entry: KeyedEntry<S, R>,
    fetch: (fence: KeyedFence) => Promise<R>,
  ): Promise<R | undefined>;
  clear(): void;
}

/** The stored answer, when it is younger than `ttlMs` and nothing has failed since. */
export function freshAnswer<S extends { at: number }, R>(
  entry: KeyedEntry<S, R> | undefined,
  now: number,
  ttlMs: number,
): S | undefined {
  if (entry?.stored === undefined || entry.failure !== undefined) return undefined;
  return now - entry.stored.at < ttlMs ? entry.stored : undefined;
}

/** The last failure, while the key is still backing off from it. */
export function backedOff<S, R>(
  entry: KeyedEntry<S, R>,
  now: number,
  backoffMs: number,
): R | undefined {
  const failure = entry.failure;
  return failure !== undefined && now - failure.at < backoffMs ? failure.read : undefined;
}

export function createKeyedReads<S, R>(maxKeys: number): KeyedReads<S, R> {
  let entries = new Map<string, KeyedEntry<S, R>>();
  let epoch = 0;

  const fence = (key: string, entry: KeyedEntry<S, R>): KeyedFence => {
    const mine = epoch;
    return {
      current: () => mine === epoch,
      holds: () => mine === epoch && entries.get(key) === entry,
    };
  };

  return {
    peek: (key) => entries.get(key),
    touch(key) {
      const e = entries.get(key) ?? {};
      entries.delete(key);
      entries.set(key, e);
      // Oldest first, skipping a read still in flight: it must stay joinable, or
      // a second request for the same key would reach the Gateway. Only
      // in-flight reads can hold the map past the cap, and they settle.
      for (const [k, v] of entries) {
        if (entries.size <= maxKeys) break;
        if (v.inflight === undefined) entries.delete(k);
      }
      return e;
    },
    fence,
    async single(key, entry, fetch) {
      const mine = fence(key, entry);
      let running = entry.inflight;
      if (running === undefined) {
        running = fetch(mine);
        entry.inflight = running;
        try {
          await running;
        } finally {
          if (entry.inflight === running) delete entry.inflight;
        }
      }
      const read = await running;
      return mine.current() ? read : undefined;
    },
    clear() {
      epoch++;
      entries = new Map();
    },
  };
}
