import { type FlagView, JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import { createFlagsCache, flagName } from "../../src/flags/flags-cache.js";
import type { ServicesClientLike } from "../../src/services/client.js";
import { flag } from "./flags-fixtures.js";
import { spyLogger } from "./helpers/fake-loggers.js";

const log = spyLogger();

type ListResult = { flags: FlagView[]; note?: string };
function setup(impl: (p: { service?: string; limit?: number }) => Promise<ListResult>) {
  const flagsList = vi.fn(impl);
  const client = { flagsList } as unknown as ServicesClientLike;
  const clock = { t: 0 };
  const cache = createFlagsCache({ client: () => client, now: () => clock.t, log });
  return { cache, flagsList, clock };
}
const ok = (flags: FlagView[]): Promise<ListResult> => Promise.resolve({ flags });

describe("createFlagsCache", () => {
  it("lists once per service per TTL, with limit 500", async () => {
    const s = setup(() => ok([flag("a")]));
    await s.cache.forServices(["pay"]);
    await s.cache.forServices(["pay"]);
    expect(s.flagsList).toHaveBeenCalledTimes(1);
    expect(s.flagsList).toHaveBeenCalledWith({ service: "pay", limit: 500 });
    s.clock.t = 5 * 60_000 + 1;
    await s.cache.forServices(["pay"]);
    expect(s.flagsList).toHaveBeenCalledTimes(2);
  });

  it("coalesces concurrent reads", async () => {
    const s = setup(() => ok([flag("a")]));
    await Promise.all([s.cache.forServices(["pay"]), s.cache.forServices(["pay"])]);
    expect(s.flagsList).toHaveBeenCalledTimes(1);
  });

  it("maps a note result to empty and caches it", async () => {
    const s = setup(() => Promise.resolve({ flags: [], note: "binds no flags" }));
    expect((await s.cache.forServices(["pay"])).size).toBe(0);
    await s.cache.forServices(["pay"]);
    expect(s.flagsList).toHaveBeenCalledTimes(1);
  });

  it("maps -32602 to empty and caches it", async () => {
    const s = setup(() => Promise.reject(new JsonRpcError("unknown", -32602, undefined)));
    expect((await s.cache.forServices(["pay"])).size).toBe(0);
    await s.cache.forServices(["pay"]);
    expect(s.flagsList).toHaveBeenCalledTimes(1);
  });

  it("does not cache other errors", async () => {
    const s = setup(() => Promise.reject(new Error("boom")));
    expect((await s.cache.forServices(["pay"])).size).toBe(0);
    await s.cache.forServices(["pay"]);
    expect(s.flagsList).toHaveBeenCalledTimes(2);
  });

  it("maps a key two providers share to both views", async () => {
    const s = setup((p) =>
      ok(p.service === "pay" ? [flag("k", "launchdarkly")] : [flag("k", "unleash")]),
    );
    const m = await s.cache.forServices(["pay", "web"]);
    expect(m.get("k")?.map((v) => v.service)).toEqual(["launchdarkly", "unleash"]);
  });

  it("lists a provider-prefixed flag under its key and under its bare name", async () => {
    // A real Unleash flag on Gateway 12.7.4: key "default:codeLens"; code names "codeLens".
    const s = setup(() => ok([flag("default:codeLens", "unleash")]));
    const m = await s.cache.forServices(["pay"]);
    expect(m.get("default:codeLens")?.map((v) => v.key)).toEqual(["default:codeLens"]);
    expect(m.get("codeLens")?.map((v) => v.key)).toEqual(["default:codeLens"]);
  });

  it("lists one name two projects share under both flags", async () => {
    const s = setup(() => ok([flag("web:dark", "unleash"), flag("mobile:dark", "unleash")]));
    const m = await s.cache.forServices(["pay", "web"]);
    expect(m.get("dark")?.map((v) => v.key)).toEqual(["web:dark", "mobile:dark"]);
  });

  it("does not duplicate a flag two services both list", async () => {
    const s = setup(() => ok([flag("k")]));
    const m = await s.cache.forServices(["pay", "web"]);
    expect(m.get("k")).toHaveLength(1);
  });

  it("clear drops entries and fences an in-flight read", async () => {
    let release: (() => void) | undefined;
    let first = true;
    const s = setup(() => {
      if (!first) return ok([flag("a")]);
      first = false;
      return new Promise((resolve) => {
        release = () => resolve({ flags: [flag("a")] });
      });
    });
    const pending = s.cache.forServices(["pay"]);
    s.cache.clear();
    release?.();
    await pending;
    await s.cache.forServices(["pay"]);
    expect(s.flagsList).toHaveBeenCalledTimes(2);
  });

  it("returns empty with no client or no ids", async () => {
    const cache = createFlagsCache({ client: () => undefined, now: () => 0, log });
    expect((await cache.forServices(["pay"])).size).toBe(0);
    expect((await cache.forServices([])).size).toBe(0);
  });
});

describe("flagName", () => {
  it("is the part after the last colon, else the key", () => {
    expect(flagName("default:codeLens")).toBe("codeLens");
    expect(flagName("proj:env:seg")).toBe("seg");
    expect(flagName("bare")).toBe("bare");
    expect(flagName("trailing:")).toBe("trailing:");
  });
});
