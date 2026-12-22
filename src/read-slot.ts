// One Gateway value read at a time per connection: the last applied success,
// the last applied failure, the read in flight, and the fence that keeps a
// cleared or overtaken read from being applied. Each cache decides for itself
// how long a value stays good. Pure.

export interface Applied<V> {
  readonly value: V;
  readonly at: number;
}

export interface Attempt<V, R> {
  /** False once clear() ran: nothing this read learned applies any more. */
  current(): boolean;
  /** Stores the value and forgets the failure, unless a later read was applied first. */
  succeeded(value: V, at: number): void;
  /** Stores the failure, unless a later read was applied first. */
  failed(read: R, at: number): void;
}

export interface ReadSlot<V, R> {
  stored(): Applied<V> | undefined;
  failure(): { read: R; at: number } | undefined;
  inflight(): Promise<R> | undefined;
  /** Runs `fetch` as the read in flight. */
  run(fetch: (attempt: Attempt<V, R>) => Promise<R>): Promise<R>;
  /** Forgets everything; a read still running can no longer apply. */
  clear(): void;
}

export function createReadSlot<V, R>(): ReadSlot<V, R> {
  let stored: Applied<V> | undefined;
  let failure: { read: R; at: number } | undefined;
  let inflight: Promise<R> | undefined;
  let epoch = 0;
  // A completed read is applied only if it started after the last one applied,
  // so an older read finishing last never overwrites a newer result.
  let started = 0;
  let applied = 0;

  const attempt = (): Attempt<V, R> => {
    const mine = epoch;
    const seq = ++started;
    const mayApply = (): boolean => {
      if (mine !== epoch || seq <= applied) return false;
      applied = seq;
      return true;
    };
    return {
      current: () => mine === epoch,
      succeeded(value, at) {
        if (!mayApply()) return;
        stored = { value, at };
        failure = undefined;
      },
      failed(read, at) {
        if (mayApply()) failure = { read, at };
      },
    };
  };

  return {
    stored: () => stored,
    failure: () => failure,
    inflight: () => inflight,
    async run(fetch) {
      const mine = epoch;
      const p = fetch(attempt());
      inflight = p;
      try {
        return await p;
      } finally {
        if (mine === epoch && inflight === p) inflight = undefined;
      }
    },
    clear() {
      epoch++;
      stored = undefined;
      failure = undefined;
      inflight = undefined;
    },
  };
}
