import type { CostWhyParams, CostWhyResult } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import { createCostCache } from "../../src/cost/cache.js";
import {
  COST_FORBIDDEN,
  COST_UNSUPPORTED,
  COST_WHY_METHOD,
  type CostClientLike,
  costErrorToken,
} from "../../src/cost/client.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { spyLogger } from "./helpers/fake-loggers.js";

const report = { empty: false, target: { kind: "service", name: "pay" } } as CostWhyResult;

const rpc = (code: number, message: string, data?: unknown) =>
  Object.assign(new Error(message), { code, ...(data === undefined ? {} : { data }) });

function setup(impl: (p: CostWhyParams) => Promise<CostWhyResult>) {
  let t = 0;
  const calls = vi.fn(impl);
  const client: CostClientLike = { costWhy: calls };
  const latch = createUnsupportedLatch();
  const log = spyLogger();
  let have: CostClientLike | undefined = client;
  const cache = createCostCache({ client: () => have, now: () => t, log, latch });
  return {
    cache,
    calls,
    latch,
    log,
    advance: (ms: number) => {
      t += ms;
    },
    drop: () => {
      have = undefined;
    },
    swap: (c: CostClientLike) => {
      have = c;
    },
  };
}

describe("costErrorToken", () => {
  it("reads the token from data.code first", () => {
    expect(costErrorToken(rpc(-32001, "no", { code: "ERR_COST_FORBIDDEN_CLIENT" }))).toBe(
      "ERR_COST_FORBIDDEN_CLIENT",
    );
  });
  it("falls back to the message's leading token", () => {
    expect(costErrorToken(rpc(-32001, "ERR_COST_FORBIDDEN_CLIENT: no"))).toBe(
      "ERR_COST_FORBIDDEN_CLIENT",
    );
  });
  it("ignores a data.code that is not an ERR_ token", () => {
    expect(costErrorToken(rpc(-32001, "plain", { code: 7 }))).toBeUndefined();
  });
});

describe("createCostCache", () => {
  it("a stored read is reused within 30 minutes and re-read after", async () => {
    const s = setup(async () => report);
    expect(await s.cache.get("pay", "14d")).toEqual({ kind: "ok", result: report, at: 0 });
    expect(s.calls).toHaveBeenCalledWith({ target: "pay", period: "14d" });
    s.advance(29 * 60_000);
    await s.cache.get("pay", "14d");
    expect(s.calls).toHaveBeenCalledTimes(1);
    s.advance(2 * 60_000);
    await s.cache.get("pay", "14d");
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("keys are target and period", async () => {
    const s = setup(async () => report);
    await s.cache.get("pay", "14d");
    await s.cache.get("pay", "month");
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("one read in flight per key", async () => {
    let release: (r: CostWhyResult) => void = () => undefined;
    const s = setup(
      () =>
        new Promise<CostWhyResult>((r) => {
          release = r;
        }),
    );
    const a = s.cache.get("pay", "14d");
    const b = s.cache.get("pay", "14d");
    release(report);
    expect((await a).kind).toBe("ok");
    expect((await b).kind).toBe("ok");
    expect(s.calls).toHaveBeenCalledTimes(1);
  });

  it("-32602 is unknown-target, cached for the TTL, its message logged at debug only", async () => {
    const s = setup(async () => {
      throw rpc(-32602, "unknown target; known: pay, web");
    });
    expect(await s.cache.get("nope", "14d")).toEqual({ kind: "unknown-target" });
    expect(await s.cache.get("nope", "14d")).toEqual({ kind: "unknown-target" });
    expect(s.calls).toHaveBeenCalledTimes(1);
    expect(s.log.debug).toHaveBeenCalledWith(expect.stringContaining("known: pay, web"));
    for (const level of [s.log.info, s.log.warn, s.log.error]) {
      expect(level).not.toHaveBeenCalledWith(expect.stringContaining("known"));
    }
  });

  it("uncached: a palette read that gets -32602 stores nothing", async () => {
    const s = setup(async () => {
      throw rpc(-32602, "unknown");
    });
    expect(await s.cache.get("typo", "14d", { uncached: true })).toEqual({
      kind: "unknown-target",
    });
    await s.cache.get("typo", "14d");
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("a burst of uncached -32602 reads never evicts panel keys", async () => {
    const s = setup(async (p) => {
      if (p.target.startsWith("typo")) throw rpc(-32602, "unknown");
      return report;
    });
    for (let i = 0; i < 50; i++) await s.cache.get(`svc${i}`, "14d");
    for (let i = 0; i < 5; i++) await s.cache.get(`typo${i}`, "14d", { uncached: true });
    s.calls.mockClear();
    for (let i = 0; i < 50; i++) await s.cache.get(`svc${i}`, "14d");
    expect(s.calls).not.toHaveBeenCalled();
  });

  it("an uncached ok read is still stored", async () => {
    const s = setup(async () => report);
    await s.cache.get("pay", "month", { uncached: true });
    await s.cache.get("pay", "month");
    expect(s.calls).toHaveBeenCalledTimes(1);
  });

  it("-32601 latches until clear", async () => {
    const s = setup(async () => {
      throw rpc(-32601, "Method not found");
    });
    expect(await s.cache.get("pay", "14d")).toEqual({
      kind: "unsupported",
      message: COST_UNSUPPORTED,
    });
    expect(s.latch.get(COST_WHY_METHOD)).toBe(COST_UNSUPPORTED);
    await s.cache.get("web", "14d");
    expect(s.calls).toHaveBeenCalledTimes(1);
    s.cache.clear();
    expect(s.latch.get(COST_WHY_METHOD)).toBeUndefined();
    await s.cache.get("web", "14d");
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("ERR_COST_FORBIDDEN_CLIENT in data.code latches with its own message", async () => {
    const s = setup(async () => {
      throw rpc(-32001, "forbidden", { code: "ERR_COST_FORBIDDEN_CLIENT" });
    });
    expect(await s.cache.get("pay", "14d")).toEqual({
      kind: "unsupported",
      message: COST_FORBIDDEN,
    });
    expect(s.latch.get(COST_WHY_METHOD)).toBe(COST_FORBIDDEN);
  });

  it("a failure backs off 30 s, ignoreBackoff re-reads", async () => {
    const s = setup(async () => {
      throw rpc(-32000, "boom");
    });
    expect(await s.cache.get("pay", "14d")).toEqual({ kind: "failed", message: "boom" });
    s.advance(29_000);
    await s.cache.get("pay", "14d");
    expect(s.calls).toHaveBeenCalledTimes(1);
    await s.cache.get("pay", "14d", { ignoreBackoff: true });
    expect(s.calls).toHaveBeenCalledTimes(2);
    s.advance(31_000);
    await s.cache.get("pay", "14d");
    expect(s.calls).toHaveBeenCalledTimes(3);
  });

  it("no client → disconnected, and the stored read is not reused", async () => {
    const s = setup(async () => report);
    await s.cache.get("pay", "14d");
    s.drop();
    expect(await s.cache.get("pay", "14d")).toEqual({ kind: "disconnected" });
  });

  it("a read finishing after clear() re-reads through the live client", async () => {
    let release: (r: CostWhyResult) => void = () => undefined;
    const s = setup(
      () =>
        new Promise<CostWhyResult>((r) => {
          release = r;
        }),
    );
    const fresh = { ...report, services: ["new"] } as CostWhyResult;
    const p = s.cache.get("pay", "14d");
    s.cache.clear();
    const second = vi.fn(async () => fresh);
    s.swap({ costWhy: second });
    release(report);
    expect(await p).toEqual({ kind: "ok", result: fresh, at: 0 });
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("a caller that joined an in-flight read also re-reads after clear()", async () => {
    let release: (r: CostWhyResult) => void = () => undefined;
    const s = setup(
      () =>
        new Promise<CostWhyResult>((r) => {
          release = r;
        }),
    );
    const fresh = { ...report, services: ["new"] } as CostWhyResult;
    const first = s.cache.get("pay", "14d");
    const joiner = s.cache.get("pay", "14d");
    s.cache.clear();
    s.swap({ costWhy: vi.fn(async () => fresh) });
    release(report);
    expect(await first).toEqual({ kind: "ok", result: fresh, at: 0 });
    expect(await joiner).toEqual({ kind: "ok", result: fresh, at: 0 });
  });

  it("an uncached read finishing after clear() re-reads through the live client", async () => {
    let release: (r: CostWhyResult) => void = () => undefined;
    const s = setup(
      () =>
        new Promise<CostWhyResult>((r) => {
          release = r;
        }),
    );
    const fresh = { ...report, services: ["new"] } as CostWhyResult;
    const p = s.cache.get("pay", "month", { uncached: true, ignoreBackoff: true });
    s.cache.clear();
    const second = vi.fn(async () => fresh);
    s.swap({ costWhy: second });
    release(report);
    expect(await p).toEqual({ kind: "ok", result: fresh, at: 0 });
    expect(second).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["has no cost.why", rpc(-32601, "no method")],
    ["refuses the editor", rpc(-32001, "ERR_COST_FORBIDDEN_CLIENT: no")],
  ])(
    "a Gateway that %s, answering after clear(), does not latch the new one",
    async (_n, error) => {
      let reject: (e: unknown) => void = () => undefined;
      const s = setup(
        () =>
          new Promise<CostWhyResult>((_r, j) => {
            reject = j;
          }),
      );
      const p = s.cache.get("pay", "14d");
      s.cache.clear();
      s.swap({ costWhy: vi.fn(async () => report) });
      reject(error);
      expect(await p).toEqual({ kind: "ok", result: report, at: 0 });
      expect(s.latch.get(COST_WHY_METHOD)).toBeUndefined();
    },
  );

  it("an uncached read reuses a fresh cached answer", async () => {
    const s = setup(async () => report);
    await s.cache.get("pay", "14d");
    await s.cache.get("pay", "14d", { uncached: true, ignoreBackoff: true });
    expect(s.calls).toHaveBeenCalledTimes(1);
  });

  it("onDidFill fires once per stored ok or unknown-target read, not for a reused one", async () => {
    const s = setup(async (p) => {
      if (p.target === "nope") throw rpc(-32602, "unknown");
      return report;
    });
    const fired = vi.fn();
    const sub = s.cache.onDidFill(fired);
    await s.cache.get("pay", "14d");
    await s.cache.get("pay", "14d");
    await s.cache.get("nope", "14d");
    expect(fired).toHaveBeenCalledTimes(2);
    sub.dispose();
    await s.cache.get("web", "14d");
    expect(fired).toHaveBeenCalledTimes(2);
  });

  it("a failed read does not fire onDidFill", async () => {
    const s = setup(async () => {
      throw rpc(-32000, "boom");
    });
    const fired = vi.fn();
    s.cache.onDidFill(fired);
    await s.cache.get("pay", "14d");
    expect(fired).not.toHaveBeenCalled();
  });

  it("the 51st key evicts the oldest idle one, never one in flight", async () => {
    let release: (r: CostWhyResult) => void = () => undefined;
    const s = setup(async (p) => {
      if (p.target === "slow") {
        return await new Promise<CostWhyResult>((r) => {
          release = r;
        });
      }
      return report;
    });
    const slow = s.cache.get("slow", "14d");
    for (let i = 0; i < 50; i++) await s.cache.get(`svc${i}`, "14d");
    // "slow" is the oldest but in flight: a second get joins it.
    const again = s.cache.get("slow", "14d");
    release(report);
    await slow;
    await again;
    expect(s.calls.mock.calls.filter(([p]) => p.target === "slow")).toHaveLength(1);
    s.calls.mockClear();
    await s.cache.get("svc0", "14d");
    expect(s.calls).toHaveBeenCalledTimes(1);
  });
});
