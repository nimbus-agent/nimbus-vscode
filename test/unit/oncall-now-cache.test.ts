import type { OncallNowResult } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../../src/logging.js";
import {
  createOncallNowCache,
  ONCALL_NOW_METHOD,
  ONCALL_NOW_UNSUPPORTED,
  type OncallClientLike,
} from "../../src/oncall/now-cache.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";

const SENTINEL = "SENTINEL-USER-NAME";
const result = { status: "ok", userName: SENTINEL } as unknown as OncallNowResult;
const result2 = { status: "ok", userName: "second" } as unknown as OncallNowResult;

function setup(impl: () => Promise<OncallNowResult>) {
  let t = 0;
  const calls = vi.fn(impl);
  const client: OncallClientLike = { oncallNow: calls };
  const latch = createUnsupportedLatch();
  const log: Logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  let have: OncallClientLike | undefined = client;
  const cache = createOncallNowCache({ client: () => have, now: () => t, log, latch });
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
  };
}
const rpc = (code: number, message: string) => Object.assign(new Error(message), { code });

describe("oncall now cache", () => {
  it("calls the client with no arguments", async () => {
    const s = setup(async () => result);
    const r = await s.cache.get({ maxAgeMs: 0 });
    expect(r).toEqual({ kind: "ok", result, at: 0 });
    expect(s.calls).toHaveBeenCalledWith();
  });

  it("maxAgeMs decides whether a stored read is reused", async () => {
    const s = setup(async () => result);
    await s.cache.get({ maxAgeMs: 0 });
    s.advance(299_998);
    await s.cache.get({ maxAgeMs: 0 });
    expect(s.calls).toHaveBeenCalledTimes(2);
    s.advance(30_000);
    await s.cache.get({ maxAgeMs: 60_000 });
    expect(s.calls).toHaveBeenCalledTimes(2);
    s.advance(30_001);
    await s.cache.get({ maxAgeMs: 60_000 });
    expect(s.calls).toHaveBeenCalledTimes(3);
  });

  it("coalesces concurrent gets, including an ignoreBackoff one", async () => {
    const s = setup(async () => result);
    await Promise.all([
      s.cache.get({ maxAgeMs: 0 }),
      s.cache.get({ maxAgeMs: 60_000 }),
      s.cache.get({ maxAgeMs: 0, ignoreBackoff: true }),
    ]);
    expect(s.calls).toHaveBeenCalledTimes(1);
  });

  it("a failure keeps its code, is not stored, and backs off 30 s", async () => {
    let fail = true;
    const s = setup(async () => {
      if (fail) throw rpc(-32602, "bad params");
      return result;
    });
    const r = await s.cache.get({ maxAgeMs: 0 });
    expect(r).toEqual({ kind: "failed", message: "bad params", code: -32602 });
    expect(await s.cache.get({ maxAgeMs: 0 })).toEqual(r);
    expect(s.calls).toHaveBeenCalledTimes(1);
    fail = false;
    expect((await s.cache.get({ maxAgeMs: 0, ignoreBackoff: true })).kind).toBe("ok");
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("a success clears the backoff", async () => {
    let fail = true;
    const s = setup(async () => {
      if (fail) throw new Error("boom");
      return result;
    });
    await s.cache.get({ maxAgeMs: 0 });
    fail = false;
    await s.cache.get({ maxAgeMs: 0, ignoreBackoff: true });
    expect(s.calls).toHaveBeenCalledTimes(2);
    // Still inside the 30 s window, but the failure is gone: a plain get calls.
    s.advance(1);
    expect((await s.cache.get({ maxAgeMs: 0 })).kind).toBe("ok");
    expect(s.calls).toHaveBeenCalledTimes(3);
  });

  it("a failure newer than the stored read is not hidden by a reuse of that read", async () => {
    let fail = false;
    const s = setup(async () => {
      if (fail) throw rpc(-32000, "down");
      return result;
    });
    await s.cache.get({ maxAgeMs: 0 });
    s.advance(10_000);
    fail = true;
    const failed = await s.cache.get({ maxAgeMs: 0, ignoreBackoff: true });
    expect(failed.kind).toBe("failed");
    s.advance(5_000);
    // A focus read: the stored success is younger than 60 s, but a refresh failed since.
    expect(await s.cache.get({ maxAgeMs: 60_000 })).toEqual(failed);
    expect(s.calls).toHaveBeenCalledTimes(2);
    // Past the backoff it reads again rather than reusing the older success.
    s.advance(30_000);
    fail = false;
    expect((await s.cache.get({ maxAgeMs: 60_000 })).kind).toBe("ok");
    expect(s.calls).toHaveBeenCalledTimes(3);
  });

  it("calls again once the backoff has passed", async () => {
    const s = setup(async () => {
      throw new Error("boom");
    });
    const r = await s.cache.get({ maxAgeMs: 0 });
    expect(r).toEqual({ kind: "failed", message: "boom", code: undefined });
    s.advance(29_999);
    await s.cache.get({ maxAgeMs: 0 });
    expect(s.calls).toHaveBeenCalledTimes(1);
    s.advance(2);
    await s.cache.get({ maxAgeMs: 0 });
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("lastGood survives a failed read and clear forgets it", async () => {
    let n = 0;
    const s = setup(async () => {
      n++;
      if (n === 2) throw new Error("boom");
      return result;
    });
    expect(s.cache.lastGood()).toBeUndefined();
    await s.cache.get({ maxAgeMs: 0 });
    s.advance(10);
    await s.cache.get({ maxAgeMs: 0 });
    expect(s.cache.lastGood()).toEqual({ result, at: 0 });
    s.cache.clear();
    expect(s.cache.lastGood()).toBeUndefined();
  });

  it("-32601 latches unsupported; clear deletes only oncall.now", async () => {
    const s = setup(async () => {
      throw rpc(-32601, "Method not found");
    });
    s.latch.set("oncall.handoff", "no handoff");
    const r = await s.cache.get({ maxAgeMs: 0 });
    expect(r).toEqual({ kind: "unsupported", message: ONCALL_NOW_UNSUPPORTED });
    expect(s.latch.get(ONCALL_NOW_METHOD)).toBe(ONCALL_NOW_UNSUPPORTED);
    expect(await s.cache.get({ maxAgeMs: 0, ignoreBackoff: true })).toEqual(r);
    expect(s.calls).toHaveBeenCalledTimes(1);
    s.cache.clear();
    expect(s.latch.get(ONCALL_NOW_METHOD)).toBeUndefined();
    expect(s.latch.get("oncall.handoff")).toBe("no handoff");
  });

  it("a read started before clear() sets neither entry nor lastGood", async () => {
    let release: (r: OncallNowResult) => void = () => {};
    let first = true;
    const s = setup(() => {
      if (first) {
        first = false;
        return new Promise<OncallNowResult>((res) => {
          release = res;
        });
      }
      return Promise.resolve(result2);
    });
    const p = s.cache.get({ maxAgeMs: 0 });
    s.cache.clear();
    release(result);
    await p;
    expect(s.cache.lastGood()).toBeUndefined();
    await s.cache.get({ maxAgeMs: 60_000 });
    expect(s.calls).toHaveBeenCalledTimes(2);
    expect(s.cache.lastGood()?.result).toBe(result2);
  });

  it("a new get while a stale read is pending calls afresh, and the stale one never lands", async () => {
    let release: (r: OncallNowResult) => void = () => {};
    let first = true;
    const s = setup(() => {
      if (first) {
        first = false;
        return new Promise<OncallNowResult>((res) => {
          release = res;
        });
      }
      return Promise.resolve(result2);
    });
    const stale = s.cache.get({ maxAgeMs: 0 });
    s.cache.clear();
    const fresh = await s.cache.get({ maxAgeMs: 0 });
    expect(s.calls).toHaveBeenCalledTimes(2);
    expect(fresh).toEqual({ kind: "ok", result: result2, at: 0 });
    release(result);
    await stale;
    expect(s.cache.lastGood()?.result).toBe(result2);
    expect(await s.cache.get({ maxAgeMs: 60_000 })).toEqual(fresh);
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("is disconnected, with no call, when there is no client", async () => {
    const s = setup(async () => result);
    s.drop();
    expect(await s.cache.get({ maxAgeMs: 0 })).toEqual({ kind: "disconnected" });
    expect(s.calls).not.toHaveBeenCalled();
  });

  it("never logs the result's contents", async () => {
    const s = setup(async () => result);
    await s.cache.get({ maxAgeMs: 0 });
    const bad = setup(async () => {
      throw new Error("x");
    });
    await bad.cache.get({ maxAgeMs: 0 });
    const all = JSON.stringify([
      ...Object.values(s.log).flatMap((f) => vi.mocked(f).mock.calls),
      ...Object.values(bad.log).flatMap((f) => vi.mocked(f).mock.calls),
    ]);
    expect(all).not.toContain(SENTINEL);
  });
});
