import type { ServicesListResult, ServiceView } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import { createCatalogCache } from "../../src/services/catalog-cache.js";
import type { ServicesClientLike } from "../../src/services/client.js";

const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };

function svc(id: string): ServiceView {
  return {
    id,
    declared: true,
    sources: [],
    repos: [],
    owners: [],
    system: null,
    lifecycle: null,
    catalogRef: null,
    codeowners: "none",
    notes: [],
  };
}

function setup(result: () => Promise<ServicesListResult>) {
  const servicesList = vi.fn(result);
  const client = { servicesList } as unknown as ServicesClientLike;
  const clock = { t: 1000 };
  let current: ServicesClientLike | undefined = client;
  const cache = createCatalogCache({ client: () => current, now: () => clock.t, log });
  return {
    cache,
    servicesList,
    clock,
    setClient: (c: ServicesClientLike | undefined) => {
      current = c;
    },
  };
}

const ok = (): Promise<ServicesListResult> =>
  Promise.resolve({ services: [svc("a"), svc("b")], matched: 2, notFetched: 0 });

describe("createCatalogCache", () => {
  it("coalesces concurrent reads into one call", async () => {
    const s = setup(ok);
    const [a, b] = await Promise.all([s.cache.get(), s.cache.get()]);
    expect(s.servicesList).toHaveBeenCalledTimes(1);
    expect(s.servicesList).toHaveBeenCalledWith({ limit: 1000 });
    expect(a).toEqual(b);
  });

  it("serves within 5 minutes, refetches after", async () => {
    const s = setup(ok);
    await s.cache.get();
    s.clock.t += 5 * 60_000 - 1;
    await s.cache.get();
    expect(s.servicesList).toHaveBeenCalledTimes(1);
    expect(s.cache.peek()).toBeDefined();
    s.clock.t += 1;
    expect(s.cache.peek()).toBeUndefined();
    await s.cache.get();
    expect(s.servicesList).toHaveBeenCalledTimes(2);
  });

  it("resolves failed on rejection, never caches it, never rejects", async () => {
    let fail = true;
    const s = setup(() => (fail ? Promise.reject(new Error("boom")) : ok()));
    const r = await s.cache.get();
    expect(r).toEqual({ kind: "failed", message: "boom" });
    fail = false;
    const r2 = await s.cache.get();
    expect(r2.kind).toBe("ok");
    expect(s.servicesList).toHaveBeenCalledTimes(2);
  });

  it("is disconnected with no client and makes no call", async () => {
    const s = setup(ok);
    s.setClient(undefined);
    expect(await s.cache.get()).toEqual({ kind: "disconnected" });
    expect(s.servicesList).not.toHaveBeenCalled();
  });

  it("clear forces a call", async () => {
    const s = setup(ok);
    await s.cache.get();
    s.cache.clear();
    expect(s.cache.peek()).toBeUndefined();
    await s.cache.get();
    expect(s.servicesList).toHaveBeenCalledTimes(2);
  });

  it("flags truncation when matched exceeds the list", async () => {
    const s = setup(() =>
      Promise.resolve({ services: [svc("a"), svc("b")], matched: 3, notFetched: 0 }),
    );
    const r = await s.cache.get();
    expect(r.kind === "ok" && r.read.truncated).toBe(true);
  });

  it("peek is undefined before the first read", () => {
    expect(setup(ok).cache.peek()).toBeUndefined();
  });

  it("fires onDidFill once per successful read only", async () => {
    let fail = true;
    const s = setup(() => (fail ? Promise.reject(new Error("x")) : ok()));
    const l = vi.fn();
    const d = s.cache.onDidFill(l);
    await s.cache.get();
    expect(l).not.toHaveBeenCalled();
    fail = false;
    await Promise.all([s.cache.get(), s.cache.get()]);
    expect(l).toHaveBeenCalledTimes(1);
    d.dispose();
    s.cache.clear();
    await s.cache.get();
    expect(l).toHaveBeenCalledTimes(1);
  });
});
