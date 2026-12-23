import type { PersonView } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import type { PeopleClientLike } from "../../src/people/client.js";
import {
  createPersonCache,
  PERSON_CACHE_MAX,
  PERSON_TTL_MS,
  PeopleNotConnected,
} from "../../src/people/person-cache.js";

const person = (id: string): PersonView => ({ id }) as unknown as PersonView;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(impl: (id: string) => Promise<PersonView | null>) {
  const peopleGet = vi.fn(impl);
  const client: Pick<PeopleClientLike, "peopleGet"> = { peopleGet };
  let t = 0;
  const cache = createPersonCache({ client: () => client, now: () => t });
  return {
    cache,
    peopleGet,
    at: (n: number) => {
      t = n;
    },
  };
}

describe("person cache", () => {
  it("serves a person for the TTL", async () => {
    const s = setup(async (id) => person(id));
    expect(await s.cache.get("a")).toEqual({ kind: "person", person: person("a") });
    s.at(PERSON_TTL_MS - 1);
    await s.cache.get("a");
    expect(s.peopleGet).toHaveBeenCalledTimes(1);
    s.at(PERSON_TTL_MS + 1);
    await s.cache.get("a");
    expect(s.peopleGet).toHaveBeenCalledTimes(2);
  });

  it("caches a null as none for the TTL", async () => {
    const s = setup(async () => null);
    expect(await s.cache.get("a")).toEqual({ kind: "none" });
    s.at(PERSON_TTL_MS - 1);
    await s.cache.get("a");
    expect(s.peopleGet).toHaveBeenCalledTimes(1);
    s.at(PERSON_TTL_MS + 1);
    await s.cache.get("a");
    expect(s.peopleGet).toHaveBeenCalledTimes(2);
  });

  it("joins concurrent reads", async () => {
    const d = deferred<PersonView | null>();
    const s = setup(() => d.promise);
    const p1 = s.cache.get("a");
    const p2 = s.cache.get("a");
    d.resolve(person("a"));
    await Promise.all([p1, p2]);
    expect(s.peopleGet).toHaveBeenCalledTimes(1);
  });

  it("does not cache a rejection", async () => {
    let fail = true;
    const s = setup(async (id) => {
      if (fail) throw new Error("boom");
      return person(id);
    });
    await expect(s.cache.get("a")).rejects.toThrow("boom");
    fail = false;
    await expect(s.cache.get("a")).resolves.toEqual({ kind: "person", person: person("a") });
    expect(s.peopleGet).toHaveBeenCalledTimes(2);
  });

  it("an old rejection does not remove a newer in-flight entry", async () => {
    const first = deferred<PersonView | null>();
    const second = deferred<PersonView | null>();
    const queue = [first, second];
    const s = setup(() => (queue.shift() as typeof first).promise);
    const p1 = s.cache.get("a");
    s.cache.clear();
    const p2 = s.cache.get("a");
    first.reject(new Error("old"));
    await expect(p1).rejects.toThrow("old");
    const p3 = s.cache.get("a");
    expect(s.peopleGet).toHaveBeenCalledTimes(2);
    second.resolve(person("a"));
    await Promise.all([p2, p3]);
  });

  it("drops the least recently used past the max, get refreshes recency", async () => {
    const s = setup(async (id) => person(id));
    for (let i = 0; i < PERSON_CACHE_MAX; i++) await s.cache.get(`p${i}`);
    await s.cache.get("p0"); // refresh p0
    await s.cache.get("extra"); // evicts p1
    expect(s.peopleGet).toHaveBeenCalledTimes(PERSON_CACHE_MAX + 1);
    await s.cache.get("p0");
    expect(s.peopleGet).toHaveBeenCalledTimes(PERSON_CACHE_MAX + 1);
    await s.cache.get("p1");
    expect(s.peopleGet).toHaveBeenCalledTimes(PERSON_CACHE_MAX + 2);
  });

  it("clear() drops the in-flight map and a pre-clear read is not stored", async () => {
    const first = deferred<PersonView | null>();
    const second = deferred<PersonView | null>();
    const queue = [first, second];
    const s = setup(() => (queue.shift() as typeof first).promise);
    const p1 = s.cache.get("a");
    s.cache.clear();
    const p2 = s.cache.get("a");
    expect(s.peopleGet).toHaveBeenCalledTimes(2);
    first.resolve(person("old"));
    await p1;
    second.reject(new Error("later"));
    await expect(p2).rejects.toThrow("later");
    // the old read must not have populated the cache
    const third = deferred<PersonView | null>();
    queue.push(third);
    const p3 = s.cache.get("a");
    expect(s.peopleGet).toHaveBeenCalledTimes(3);
    third.resolve(null);
    expect(await p3).toEqual({ kind: "none" });
  });

  it("rejects with PeopleNotConnected when there is no client", async () => {
    const cache = createPersonCache({ client: () => undefined, now: () => 0 });
    await expect(cache.get("a")).rejects.toBeInstanceOf(PeopleNotConnected);
  });
});
