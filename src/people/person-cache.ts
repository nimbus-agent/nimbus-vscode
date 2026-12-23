import type { PersonView } from "@nimbus-dev/client";
import type { PeopleClientLike } from "./client.js";

export const PERSON_TTL_MS = 600_000;
export const PERSON_CACHE_MAX = 200;

export class PeopleNotConnected extends Error {
  constructor() {
    super("Not connected to the Nimbus Gateway.");
    this.name = "PeopleNotConnected";
  }
}

export type PersonRead = { kind: "person"; person: PersonView } | { kind: "none" };

export interface PersonCache {
  /** Rejects with `PeopleNotConnected`, or the client's error; neither is cached. */
  get(id: string): Promise<PersonRead>;
  clear(): void;
}

interface Deps {
  client(): Pick<PeopleClientLike, "peopleGet"> | undefined;
  now(): number;
}

/** The entry object is the identity of one read. */
interface Entry {
  promise?: Promise<PersonRead>;
}

export function createPersonCache(deps: Deps): PersonCache {
  // Map insertion order is recency order: a hit is deleted and re-set.
  const done = new Map<string, { read: PersonRead; at: number }>();
  // clear() unregisters entries, so a stale read neither stores nor removes a newer one.
  const inflight = new Map<string, Entry>();

  const run = async (
    id: string,
    client: Pick<PeopleClientLike, "peopleGet">,
    entry: Entry,
  ): Promise<PersonRead> => {
    try {
      const r = await client.peopleGet(id);
      const read: PersonRead = r === null ? { kind: "none" } : { kind: "person", person: r };
      if (inflight.get(id) === entry) {
        done.set(id, { read, at: deps.now() });
        while (done.size > PERSON_CACHE_MAX) {
          const oldest = done.keys().next();
          if (oldest.done === true) break;
          done.delete(oldest.value);
        }
      }
      return read;
    } finally {
      if (inflight.get(id) === entry) inflight.delete(id);
    }
  };

  return {
    get: async (id) => {
      const hit = done.get(id);
      if (hit !== undefined) {
        done.delete(id);
        if (deps.now() - hit.at < PERSON_TTL_MS) {
          done.set(id, hit);
          return hit.read;
        }
      }
      const pending = inflight.get(id);
      if (pending?.promise !== undefined) return await pending.promise;
      const client = deps.client();
      if (client === undefined) throw new PeopleNotConnected();
      const entry: Entry = {};
      inflight.set(id, entry);
      const p = run(id, client, entry);
      entry.promise = p;
      return await p;
    },
    clear: () => {
      done.clear();
      inflight.clear();
    },
  };
}
