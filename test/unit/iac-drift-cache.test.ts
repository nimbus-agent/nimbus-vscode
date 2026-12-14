import type { IacDriftFinding } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import { createIacDriftCache, type IacClientLike } from "../../src/iac/drift-cache.js";
import type { Logger } from "../../src/logging.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";

const log: Logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
const finding: IacDriftFinding = {
  workdir: "/a",
  checkedAt: 1,
  startedBy: "schedule",
  status: "clean",
  driftCount: 0,
  plannedChanges: 0,
  lines: [],
};

function setup(impl: () => Promise<{ findings: IacDriftFinding[] }>) {
  let t = 0;
  const calls = vi.fn(impl);
  const client: IacClientLike = { iacDriftLatest: calls };
  const latch = createUnsupportedLatch();
  let have: IacClientLike | undefined = client;
  const cache = createIacDriftCache({ client: () => have, now: () => t, log, latch });
  return {
    cache,
    calls,
    latch,
    advance: (ms: number) => {
      t += ms;
    },
    drop: () => {
      have = undefined;
    },
  };
}
const rpc = (code: number, message: string, token?: string) =>
  Object.assign(new Error(message), { code, ...(token === undefined ? {} : { data: token }) });
const tokenErr = (code: number, token: string) => {
  const e = Object.assign(new Error(`${token}: nope`), { code });
  return e;
};

describe("iac drift cache", () => {
  it("coalesces concurrent gets and caches for 5 minutes", async () => {
    const s = setup(async () => ({ findings: [finding] }));
    const [a, b] = await Promise.all([s.cache.get(), s.cache.get()]);
    expect(a).toEqual({ kind: "ok", findings: [finding] });
    expect(b).toEqual(a);
    expect(s.calls).toHaveBeenCalledTimes(1);
    s.advance(4 * 60_000);
    await s.cache.get();
    expect(s.calls).toHaveBeenCalledTimes(1);
    s.advance(60_001);
    await s.cache.get();
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("fresh always calls, bypassing TTL and backoff", async () => {
    const s = setup(async () => ({ findings: [] }));
    await s.cache.get();
    await s.cache.get({ fresh: true });
    expect(s.calls).toHaveBeenCalledTimes(2);
    const f = setup(async () => {
      throw new Error("boom");
    });
    expect((await f.cache.get()).kind).toBe("failed");
    await f.cache.get({ fresh: true });
    expect(f.calls).toHaveBeenCalledTimes(2);
  });

  it("a failure is not cached and backs off 30 s", async () => {
    let n = 0;
    const s = setup(async () => {
      n++;
      if (n === 1) throw new Error("boom");
      return { findings: [finding] };
    });
    expect(await s.cache.get()).toEqual({ kind: "failed", message: "boom" });
    expect((await s.cache.get()).kind).toBe("failed");
    expect(s.calls).toHaveBeenCalledTimes(1);
    s.advance(30_001);
    expect((await s.cache.get()).kind).toBe("ok");
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it.each([
    [rpc(-32601, "Method not found"), "This Gateway has no IaC drift."],
    [
      tokenErr(-32000, "ERR_IAC_DRIFT_OWNER_ONLY"),
      "This Gateway does not serve IaC drift to the editor — update the Nimbus Gateway.",
    ],
    [tokenErr(-32000, "ERR_IAC_DRIFT_UNAVAILABLE"), "This Gateway has no IaC drift runner."],
  ])("latches %# as unsupported until clear()", async (err, message) => {
    const s = setup(async () => {
      throw err;
    });
    expect(await s.cache.get()).toEqual({ kind: "unsupported", message });
    expect(await s.cache.get({ fresh: true })).toEqual({ kind: "unsupported", message });
    expect(s.calls).toHaveBeenCalledTimes(1);
    s.latch.set("prreview.run", "x");
    s.cache.clear();
    expect(s.latch.get("iac.driftLatest")).toBeUndefined();
    expect(s.latch.get("prreview.run")).toBe("x");
    await s.cache.get();
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("an unknown -32000 fails without latching", async () => {
    const s = setup(async () => {
      throw tokenErr(-32000, "ERR_OTHER");
    });
    expect((await s.cache.get()).kind).toBe("failed");
    expect(s.latch.get("iac.driftLatest")).toBeUndefined();
  });

  it("an older read finishing last does not overwrite a newer one", async () => {
    const newer: IacDriftFinding = { ...finding, workdir: "/b", status: "drift" };
    let resolveA: (v: { findings: IacDriftFinding[] }) => void = () => undefined;
    let resolveB: (v: { findings: IacDriftFinding[] }) => void = () => undefined;
    let n = 0;
    const s = setup(
      () =>
        new Promise((res) => {
          n++;
          if (n === 1) resolveA = res;
          else resolveB = res;
        }),
    );
    const a = s.cache.get();
    const b = s.cache.get({ fresh: true });
    resolveB({ findings: [newer] });
    await b;
    resolveA({ findings: [finding] });
    await a;
    expect(await s.cache.get()).toEqual({ kind: "ok", findings: [newer] });
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("an older success finishing last does not clear a newer failure's backoff", async () => {
    let resolveA: (v: { findings: IacDriftFinding[] }) => void = () => undefined;
    let rejectB: (e: unknown) => void = () => undefined;
    let n = 0;
    const s = setup(
      () =>
        new Promise((res, rej) => {
          n++;
          if (n === 1) resolveA = res;
          else rejectB = rej;
        }),
    );
    const a = s.cache.get();
    const b = s.cache.get({ fresh: true });
    rejectB(new Error("boom"));
    expect((await b).kind).toBe("failed");
    resolveA({ findings: [finding] });
    expect(await a).toEqual({ kind: "ok", findings: [finding] });
    expect(await s.cache.get()).toEqual({ kind: "failed", message: "boom" });
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("is disconnected with no client", async () => {
    const s = setup(async () => ({ findings: [] }));
    s.drop();
    expect(await s.cache.get()).toEqual({ kind: "disconnected" });
  });
});
