import type { OncallNowResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  createOncallChipController,
  ONCALL_FOCUS_MAX_AGE_MS,
  ONCALL_POLL_MS,
} from "../../src/oncall/chip.js";
import {
  ONCALL_STALE_MS,
  type OncallNowCache,
  type OncallRead,
} from "../../src/oncall/now-cache.js";
import type { StatusBarItemHandle } from "../../src/vscode-shim.js";

const T0 = 1_800_000_000_000;

function result(over: Partial<OncallNowResult> = {}): OncallNowResult {
  return {
    status: "ok",
    asOfMs: T0,
    query: null,
    resolvedVia: null,
    youAreOnCall: true,
    sources: [],
    shifts: [],
    next: [],
    known: [],
    gaps: [],
    ...over,
  };
}
const ok = (over: Partial<OncallNowResult> = {}, at = T0): OncallRead => ({
  kind: "ok",
  result: result(over),
  at,
});

function setup(opts: { enabled?: boolean; connected?: boolean } = {}) {
  const s = {
    enabled: opts.enabled ?? true,
    connected: opts.connected ?? true,
    now: T0,
    reads: [] as OncallRead[],
    gets: [] as Array<{ maxAgeMs: number; ignoreBackoff?: true }>,
    clears: 0,
    good: undefined as { result: OncallNowResult; at: number } | undefined,
    pending: undefined as ((r: OncallRead) => void) | undefined,
    timers: [] as Array<{ ms: number; fn: () => void; disposed: boolean }>,
    shows: 0,
    hides: 0,
    disposed: false,
  };
  const item: StatusBarItemHandle = {
    text: "",
    tooltip: undefined,
    command: undefined,
    backgroundColor: undefined,
    show: () => {
      s.shows++;
    },
    hide: () => {
      s.hides++;
    },
    dispose: () => {
      s.disposed = true;
    },
  };
  const cache: OncallNowCache = {
    get: (o) => {
      s.gets.push(o);
      if (s.pending !== undefined) return Promise.resolve({ kind: "disconnected" });
      const r = s.reads.shift() ?? ok();
      if (r.kind === "ok") s.good = { result: r.result, at: r.at };
      return Promise.resolve(r);
    },
    lastGood: () => s.good,
    clear: () => {
      s.clears++;
      s.good = undefined;
    },
  };
  const c = createOncallChipController({
    item,
    cache,
    enabled: () => s.enabled,
    isConnected: () => s.connected,
    now: () => s.now,
    every: (ms, fn) => {
      const t = { ms, fn, disposed: false };
      s.timers.push(t);
      return {
        dispose: () => {
          t.disposed = true;
        },
      };
    },
  });
  const live = () => s.timers.filter((t) => !t.disposed);
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { s, c, item, live, flush };
}

describe("oncall chip controller", () => {
  it("connected() reads once with maxAge 0 and starts a 5 minute timer", async () => {
    const { s, c, live, flush } = setup();
    c.connected();
    await flush();
    expect(s.gets).toEqual([{ maxAgeMs: 0 }]);
    expect(live()).toHaveLength(1);
    expect(live()[0]?.ms).toBe(ONCALL_POLL_MS);
    expect(ONCALL_POLL_MS).toBe(300_000);
    expect(s.shows).toBe(1);
  });

  it("ticks, focus and connector changes use their own max ages", async () => {
    const { s, c, live, flush } = setup();
    c.connected();
    await flush();
    s.gets.length = 0;
    live()[0]?.fn();
    await flush();
    c.focused();
    await flush();
    c.connectorConfigChanged();
    await flush();
    expect(s.gets).toEqual([{ maxAgeMs: 0 }, { maxAgeMs: 60_000 }, { maxAgeMs: 0 }]);
    expect(ONCALL_FOCUS_MAX_AGE_MS).toBe(60_000);
  });

  it("readNow ignores backoff, renders and returns the read", async () => {
    const { s, c, item } = setup();
    s.reads.push(ok({ youAreOnCall: true }));
    const r = await c.readNow();
    expect(s.gets).toEqual([{ maxAgeMs: 0, ignoreBackoff: true }]);
    expect(r.kind).toBe("ok");
    expect(item.text).toBe("$(bell) On call");
  });

  it("reads nothing while disconnected", async () => {
    const { s, c, live, flush } = setup({ connected: false });
    c.focused();
    c.connectorConfigChanged();
    c.settingChanged();
    await flush();
    expect(s.gets).toEqual([]);
    expect(live()).toHaveLength(0);
    s.connected = true;
    c.connected();
    await flush();
    expect(live()).toHaveLength(1);
  });

  it("a stale timer tick while disconnected does not read", async () => {
    const { s, c, live, flush } = setup();
    c.connected();
    await flush();
    const tick = live()[0]?.fn;
    s.gets.length = 0;
    s.connected = false;
    tick?.();
    await flush();
    expect(s.gets).toEqual([]);
  });

  it("disconnected() stops the timer, clears the cache and hides; connected() clears first", async () => {
    const { s, c, live, flush } = setup();
    c.connected();
    await flush();
    expect(s.clears).toBe(1);
    s.connected = false;
    const hides = s.hides;
    c.disconnected();
    expect(live()).toHaveLength(0);
    expect(s.clears).toBe(2);
    expect(s.hides).toBeGreaterThan(hides);
  });

  it("keeps exactly one timer across repeated starts", async () => {
    const { c, live, flush } = setup();
    c.connected();
    c.connected();
    c.settingChanged();
    await flush();
    expect(live()).toHaveLength(1);
  });

  it("an unsupported read hides and stops the timer; a reconnect restarts it", async () => {
    const { s, c, live, flush } = setup();
    s.reads.push({ kind: "unsupported", message: "no" });
    c.connected();
    await flush();
    expect(live()).toHaveLength(0);
    expect(s.shows).toBe(0);
    c.connected();
    await flush();
    expect(live()).toHaveLength(1);
  });

  it("a no_data read keeps the timer running", async () => {
    const { s, c, live, flush } = setup();
    s.reads.push(ok({ status: "no_data" }));
    c.connected();
    await flush();
    expect(live()).toHaveLength(1);
    expect(s.shows).toBe(0);
  });

  it("re-renders on every tick: a failed tick with a stale last good hides", async () => {
    const { s, c, live, item, flush } = setup();
    c.connected();
    await flush();
    expect(s.shows).toBe(1);
    s.now = T0 + ONCALL_STALE_MS + 60_000;
    s.reads.push({ kind: "failed", message: "boom", code: undefined });
    const hides = s.hides;
    live()[0]?.fn();
    await flush();
    expect(s.hides).toBe(hides + 1);
    expect(item.text).toBeDefined();
  });

  it("writes backgroundColor explicitly", async () => {
    const { s, c, item } = setup();
    s.reads.push(ok({ status: "none_on_call", youAreOnCall: false }));
    await c.readNow();
    expect(item.backgroundColor).toEqual({ id: "statusBarItem.warningBackground" });
    s.reads.push(ok());
    await c.readNow();
    expect(item.backgroundColor).toBeUndefined();
  });

  it("settingChanged off stops and hides; on reads and starts", async () => {
    const { s, c, live, flush } = setup();
    c.connected();
    await flush();
    s.enabled = false;
    c.settingChanged();
    expect(live()).toHaveLength(0);
    expect(s.hides).toBeGreaterThan(0);
    s.gets.length = 0;
    s.enabled = true;
    c.settingChanged();
    await flush();
    expect(s.gets).toEqual([{ maxAgeMs: 0 }]);
    expect(live()).toHaveLength(1);
  });

  it("the setting turned off while a get is pending leaves the chip hidden", async () => {
    const { s, item } = setup();
    let release: (r: OncallRead) => void = () => {};
    const pendingRead = new Promise<OncallRead>((r) => {
      release = r;
    });
    const held = createHeld(s, item, pendingRead);
    held.c.connected();
    held.s.enabled = false;
    held.c.settingChanged();
    release(ok());
    await new Promise((r) => setTimeout(r, 0));
    expect(held.s.shows).toBe(0);
  });

  it("a read pending across a reconnect is dropped", async () => {
    const st = { enabled: true, connected: true, shows: 0, timers: 0, live: 0 };
    let release: (r: OncallRead) => void = () => {};
    let first = true;
    const item: StatusBarItemHandle = {
      text: "",
      tooltip: undefined,
      command: undefined,
      backgroundColor: undefined,
      show: () => {
        st.shows++;
      },
      hide: () => {},
      dispose: () => {},
    };
    const cache: OncallNowCache = {
      get: () => {
        if (first) {
          first = false;
          return new Promise<OncallRead>((r) => {
            release = r;
          });
        }
        return Promise.resolve({ kind: "no_data" } as unknown as OncallRead);
      },
      lastGood: () => undefined,
      clear: () => {},
    };
    const c = createOncallChipController({
      item,
      cache,
      enabled: () => st.enabled,
      isConnected: () => st.connected,
      now: () => T0,
      every: () => {
        st.live++;
        return {
          dispose: () => {
            st.live--;
          },
        };
      },
    });
    c.connected();
    c.disconnected();
    c.connected();
    release({ kind: "unsupported", message: "old" });
    await new Promise((r) => setTimeout(r, 0));
    expect(st.live).toBe(1);
    expect(st.shows).toBe(0);
  });

  describe("readNow across a connection change", () => {
    function held() {
      const st = { connected: true, gets: 0 };
      const releases: Array<(r: OncallRead) => void> = [];
      const cache: OncallNowCache = {
        get: () => {
          st.gets++;
          return new Promise<OncallRead>((r) => {
            releases.push(r);
          });
        },
        lastGood: () => undefined,
        clear: () => {},
      };
      const item: StatusBarItemHandle = {
        text: "",
        tooltip: undefined,
        command: undefined,
        backgroundColor: undefined,
        show: () => {},
        hide: () => {},
        dispose: () => {},
      };
      const c = createOncallChipController({
        item,
        cache,
        enabled: () => false,
        isConnected: () => st.connected,
        now: () => T0,
        every: () => ({ dispose: () => {} }),
      });
      return { st, releases, c };
    }
    const tick = () => new Promise((r) => setTimeout(r, 0));

    it("a read from before a disconnect returns disconnected, not the stale result", async () => {
      const { st, releases, c } = held();
      const p = c.readNow();
      st.connected = false;
      c.disconnected();
      releases[0]?.(ok({ youAreOnCall: true }));
      expect(await p).toEqual({ kind: "disconnected" });
      expect(st.gets).toBe(1);
    });

    it("a read from before a reconnect reads again on the new connection", async () => {
      const { st, releases, c } = held();
      const p = c.readNow();
      c.disconnected();
      c.connected();
      releases[0]?.(ok({ youAreOnCall: true }));
      await tick();
      expect(st.gets).toBe(2);
      const fresh = ok({ youAreOnCall: false });
      releases[1]?.(fresh);
      expect(await p).toEqual(fresh);
    });
  });

  it("readNow while disconnected returns disconnected without a get; setting off still reads", async () => {
    const { s, c } = setup({ connected: false });
    expect(await c.readNow()).toEqual({ kind: "disconnected" });
    expect(s.gets).toEqual([]);
    s.connected = true;
    s.enabled = false;
    const r = await c.readNow();
    expect(r.kind).toBe("ok");
    expect(s.gets).toEqual([{ maxAgeMs: 0, ignoreBackoff: true }]);
  });

  it("connected() and focused() with the setting off read nothing and start no timer", async () => {
    const { s, c, live, flush } = setup({ enabled: false });
    c.connected();
    c.focused();
    await flush();
    expect(s.gets).toEqual([]);
    expect(live()).toHaveLength(0);
  });

  it("dispose stops the timer and disposes the item", async () => {
    const { s, c, live, flush } = setup();
    c.connected();
    await flush();
    c.dispose();
    expect(live()).toHaveLength(0);
    expect(s.disposed).toBe(true);
  });
});

function createHeld(
  s: { enabled: boolean; shows: number; hides: number; now: number },
  _item: StatusBarItemHandle,
  pending: Promise<OncallRead>,
) {
  const st = { ...s, enabled: true, connected: true };
  const item: StatusBarItemHandle = {
    text: "",
    tooltip: undefined,
    command: undefined,
    backgroundColor: undefined,
    show: () => {
      st.shows++;
    },
    hide: () => {
      st.hides++;
    },
    dispose: () => {},
  };
  const cache: OncallNowCache = {
    get: () => pending,
    lastGood: () => ({ result: result(), at: T0 }),
    clear: () => {},
  };
  const c = createOncallChipController({
    item,
    cache,
    enabled: () => st.enabled,
    isConnected: () => st.connected,
    now: () => T0,
    every: () => ({ dispose: () => {} }),
  });
  return { c, s: st };
}
