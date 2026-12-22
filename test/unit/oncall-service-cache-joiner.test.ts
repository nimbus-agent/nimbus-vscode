import type { OncallNowResult } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import { createOncallServiceCache } from "../../src/oncall/service-cache.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";

const old = { status: "ok", shifts: [{ userName: "before" }] } as unknown as OncallNowResult;
const fresh = { status: "ok", shifts: [] } as unknown as OncallNowResult;

describe("createOncallServiceCache, a caller that joined a read", () => {
  it("is not handed the answer of a read that clear() overtook", async () => {
    let release: (r: OncallNowResult) => void = () => {};
    let n = 0;
    const oncallNow = vi.fn(() => {
      n++;
      if (n > 1) return Promise.resolve(fresh);
      return new Promise<OncallNowResult>((resolve) => {
        release = resolve;
      });
    });
    const cache = createOncallServiceCache({
      client: () => ({ oncallNow }),
      now: () => 0,
      log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      latch: createUnsupportedLatch(),
    });

    const starter = cache.get("pay");
    const joiner = cache.get("pay");
    cache.clear();
    release(old);

    expect(await starter).toEqual({ kind: "ok", result: fresh, at: 0 });
    expect(await joiner).toEqual({ kind: "ok", result: fresh, at: 0 });
  });
});
