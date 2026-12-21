import type { OncallNowParams, OncallNowResult } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../../src/logging.js";
import {
  createOncallNowCache,
  ONCALL_NOW_METHOD,
  ONCALL_NOW_UNSUPPORTED,
  type OncallClientLike,
} from "../../src/oncall/now-cache.js";
import { createOncallServiceCache } from "../../src/oncall/service-cache.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";

const SENTINEL = "SENTINEL-USER-NAME";
const result = {
  status: "ok",
  shifts: [{ userName: SENTINEL }],
} as unknown as OncallNowResult;

const rpc = (code: number, message: string) => Object.assign(new Error(message), { code });

function setup(impl: (p?: OncallNowParams) => Promise<OncallNowResult>) {
  let t = 0;
  const calls = vi.fn(impl);
  const client: OncallClientLike = { oncallNow: calls };
  const latch = createUnsupportedLatch();
  const log: Logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  let have: OncallClientLike | undefined = client;
  const deps = { client: () => have, now: () => t, log, latch };
  const cache = createOncallServiceCache(deps);
  return {
    cache,
    deps,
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

describe("createOncallServiceCache", () => {
  it("reads once per key within 5 minutes", async () => {
    const s = setup(async () => result);
    expect(await s.cache.get("pay")).toEqual({ kind: "ok", result, at: 0 });
    expect(s.calls).toHaveBeenCalledWith({ service: "pay" });
    s.advance(299_999);
    await s.cache.get("pay");
    expect(s.calls).toHaveBeenCalledTimes(1);
    s.advance(1);
    await s.cache.get("pay");
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("keys are separate", async () => {
    const s = setup(async () => result);
    await s.cache.get("pay");
    await s.cache.get("ledger");
    expect(s.calls).toHaveBeenCalledTimes(2);
    expect(s.calls).toHaveBeenLastCalledWith({ service: "ledger" });
  });

  it("joins a read in flight", async () => {
    const s = setup(async () => result);
    const [a, b] = await Promise.all([s.cache.get("pay"), s.cache.get("pay")]);
    expect(s.calls).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });

  it("backs off 30 s per key after a failure", async () => {
    let fail = true;
    const s = setup(async () => {
      if (fail) throw new Error("boom");
      return result;
    });
    const first = await s.cache.get("pay");
    expect(first).toMatchObject({ kind: "failed", message: "boom" });
    fail = false;
    s.advance(1);
    expect(await s.cache.get("pay")).toEqual(first);
    expect(s.calls).toHaveBeenCalledTimes(1);
    await s.cache.get("ledger");
    expect(s.calls).toHaveBeenCalledTimes(2);
    s.advance(29_999);
    expect(await s.cache.get("pay")).toMatchObject({ kind: "ok" });
    expect(s.calls).toHaveBeenCalledTimes(3);
  });

  it("ignoreBackoff skips the backoff", async () => {
    let fail = true;
    const s = setup(async () => {
      if (fail) throw new Error("boom");
      return result;
    });
    await s.cache.get("pay");
    fail = false;
    s.advance(1);
    expect(await s.cache.get("pay", { ignoreBackoff: true })).toMatchObject({ kind: "ok" });
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("-32601 latches the shared method, for the chip too", async () => {
    const s = setup(async () => {
      throw rpc(-32601, "Method not found");
    });
    expect(await s.cache.get("pay")).toEqual({
      kind: "unsupported",
      message: ONCALL_NOW_UNSUPPORTED,
    });
    expect(s.latch.get(ONCALL_NOW_METHOD)).toBe(ONCALL_NOW_UNSUPPORTED);
    await s.cache.get("other");
    expect(s.calls).toHaveBeenCalledTimes(1);
    const chip = createOncallNowCache(s.deps);
    expect(await chip.get({ maxAgeMs: 0 })).toMatchObject({ kind: "unsupported" });
    expect(s.calls).toHaveBeenCalledTimes(1);
  });

  it("disconnected, even with a fresh stored read", async () => {
    const s = setup(async () => result);
    await s.cache.get("pay");
    s.drop();
    expect(await s.cache.get("pay")).toEqual({ kind: "disconnected" });
    expect(await s.cache.get("new")).toEqual({ kind: "disconnected" });
  });

  it("failed carries the code, and a -32602 is logged once with the service", async () => {
    const s = setup(async () => {
      throw rpc(-32602, "service too long");
    });
    expect(await s.cache.get("pay\nroll")).toMatchObject({ kind: "failed", code: -32602 });
    expect(s.log.warn).toHaveBeenCalledTimes(1);
    const msg = String(vi.mocked(s.log.warn).mock.calls[0]?.[0]);
    expect(msg).toContain("oncall.now rejected");
    expect(msg).toContain("pay roll");
    expect(msg).not.toContain("\n");
    s.advance(1);
    await s.cache.get("pay\nroll");
    expect(s.log.warn).toHaveBeenCalledTimes(1);
  });

  it("drops the oldest key past 50", async () => {
    const s = setup(async () => result);
    for (let i = 0; i < 51; i++) await s.cache.get(`svc-${i}`);
    expect(s.calls).toHaveBeenCalledTimes(51);
    await s.cache.get("svc-50");
    expect(s.calls).toHaveBeenCalledTimes(51);
    await s.cache.get("svc-0");
    expect(s.calls).toHaveBeenCalledTimes(52);
  });

  it("clear fences an in-flight read and lifts the latch", async () => {
    let release: (r: OncallNowResult) => void = () => {};
    const s = setup(
      () =>
        new Promise<OncallNowResult>((res) => {
          release = res;
        }),
    );
    const pending = s.cache.get("pay");
    s.latch.set(ONCALL_NOW_METHOD, "x");
    s.cache.clear();
    expect(s.latch.get(ONCALL_NOW_METHOD)).toBeUndefined();
    release(result);
    // The stale caller re-reads; release that second read too.
    await vi.waitFor(() => expect(s.calls).toHaveBeenCalledTimes(2));
    release(result);
    await pending;
    // The stale answer was not stored, the fresh one was.
    await s.cache.get("pay");
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("never logs the result", async () => {
    const s = setup(async () => result);
    await s.cache.get("pay");
    const all = [s.log.info, s.log.warn, s.log.error, s.log.debug].flatMap((f) =>
      vi.mocked(f).mock.calls.flat().map(String),
    );
    expect(all.join(" ")).not.toContain(SENTINEL);
  });
});

describe("createOncallServiceCache after a clear", () => {
  it("a read started before clear() does not hand its answer to its caller", async () => {
    let release: (r: OncallNowResult) => void = () => {};
    const fresh = { status: "ok", shifts: [] } as unknown as OncallNowResult;
    let n = 0;
    const s = setup(() => {
      n++;
      if (n === 1) {
        return new Promise<OncallNowResult>((res) => {
          release = res;
        });
      }
      return Promise.resolve(fresh);
    });
    const pending = s.cache.get("pay");
    s.cache.clear();
    release(result);
    expect(await pending).toEqual({ kind: "ok", result: fresh, at: 0 });
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("…and says disconnected when the connection went with it", async () => {
    let release: (r: OncallNowResult) => void = () => {};
    const s = setup(
      () =>
        new Promise<OncallNowResult>((res) => {
          release = res;
        }),
    );
    const pending = s.cache.get("pay");
    s.cache.clear();
    s.drop();
    release(result);
    expect(await pending).toEqual({ kind: "disconnected" });
  });

  it("eviction keeps a read in flight single-flight", async () => {
    const releases: Array<() => void> = [];
    const s = setup(
      () =>
        new Promise<OncallNowResult>((res) => {
          releases.push(() => res(result));
        }),
    );
    const first = s.cache.get("svc-0");
    const rest = Array.from({ length: 50 }, (_, i) => s.cache.get(`svc-${i + 1}`));
    const again = s.cache.get("svc-0");
    expect(s.calls).toHaveBeenCalledTimes(51);
    for (const r of releases) r();
    await Promise.all([first, again, ...rest]);
  });
});
