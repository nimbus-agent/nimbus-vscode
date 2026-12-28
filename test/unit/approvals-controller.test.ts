import type { ApprovalProposal } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  APPROVALS_EVENT_DEBOUNCE_MS,
  APPROVALS_EXPIRY_MARGIN_MS,
  APPROVALS_FOCUS_MAX_AGE_MS,
  APPROVALS_POLL_MS,
  APPROVALS_SLOW_POLL_MS,
  createApprovalsController,
} from "../../src/approvals/controller.js";
import { type ApprovalsNotice, createNotifyTracker } from "../../src/approvals/notify.js";
import type { ApprovalsQueueCache, ApprovalsRead } from "../../src/approvals/queue-cache.js";
import type { StatusBarItemHandle } from "../../src/vscode-shim.js";
import { nextTurn } from "./helpers/next-turn.js";

const T0 = 1_800_000_000_000;
const p = (id: string): ApprovalProposal => ({
  id,
  actionType: "github.comment",
  wave: 2,
  typedConfirm: false,
  label: `label ${id}`,
  labelSource: "declared",
  summary: "s",
  createdAt: T0 - 1,
  expiresAt: T0 + 3_600_000,
});
const ok = (...ids: string[]): ApprovalsRead => ({ kind: "ok", proposals: ids.map(p), at: T0 });

function setup(opts: { showItem?: boolean; notify?: boolean; connected?: boolean } = {}) {
  const s = {
    showItem: opts.showItem ?? true,
    notify: opts.notify ?? true,
    connected: opts.connected ?? true,
    queue: [] as ApprovalsRead[],
    gets: [] as Array<{ maxAgeMs: number; ignoreBackoff?: true }>,
    clears: 0,
    good: undefined as { proposals: ApprovalProposal[]; at: number } | undefined,
    held: undefined as ((r: ApprovalsRead) => void) | undefined,
    hold: false,
    timers: [] as Array<{ ms: number; fn: () => void; disposed: boolean }>,
    afters: [] as Array<{ ms: number; fn: () => void; disposed: boolean }>,
    visible: false,
    notices: [] as ApprovalsNotice[],
  };
  const item: StatusBarItemHandle = {
    text: "",
    tooltip: undefined,
    command: undefined,
    backgroundColor: undefined,
    show: () => {
      s.visible = true;
    },
    hide: () => {
      s.visible = false;
    },
    dispose: () => {},
  };
  const settle = (r: ApprovalsRead): ApprovalsRead => {
    if (r.kind === "ok") s.good = { proposals: r.proposals, at: r.at };
    return r;
  };
  const cache: ApprovalsQueueCache = {
    get: (o) => {
      s.gets.push(o);
      const r = s.queue.shift() ?? ok();
      if (s.hold) {
        s.hold = false;
        return new Promise((res) => {
          s.held = (x) => res(settle(x));
        });
      }
      return Promise.resolve(settle(r));
    },
    lastGood: () => s.good,
    clear: () => {
      s.clears++;
      s.good = undefined;
    },
  };
  const c = createApprovalsController({
    item,
    cache,
    tracker: createNotifyTracker(),
    showItem: () => s.showItem,
    notify: () => s.notify,
    isConnected: () => s.connected,
    now: () => T0,
    every: (ms, fn) => {
      const t = { ms, fn, disposed: false };
      s.timers.push(t);
      return {
        dispose: () => {
          t.disposed = true;
        },
      };
    },
    after: (ms, fn) => {
      // A one-shot timer is gone once it fires, as a real setTimeout is.
      const t = { ms, fn: () => {}, disposed: false };
      t.fn = () => {
        t.disposed = true;
        fn();
      };
      s.afters.push(t);
      return {
        dispose: () => {
          t.disposed = true;
        },
      };
    },
    announce: (n) => {
      s.notices.push(n);
    },
  });
  const live = () => s.timers.filter((t) => !t.disposed);
  const pending = () => s.afters.filter((t) => !t.disposed);
  return { s, c, live, pending, flush: nextTurn, item };
}

describe("approvals controller", () => {
  it("polls every 60 s while connected", async () => {
    const { c, live, flush } = setup();
    c.connected();
    await flush();
    expect(live().map((t) => t.ms)).toEqual([APPROVALS_POLL_MS]);
    expect(APPROVALS_POLL_MS).toBe(60_000);
  });

  it("focus reuses a read younger than 60 s", async () => {
    const { s, c, flush } = setup();
    c.connected();
    await flush();
    c.focused();
    await flush();
    expect(s.gets.at(-1)).toEqual({ maxAgeMs: APPROVALS_FOCUS_MAX_AGE_MS });
    expect(APPROVALS_FOCUS_MAX_AGE_MS).toBe(60_000);
  });

  it("shows the item while something waits, hides it when nothing does", async () => {
    const { s, c, live, flush, item } = setup();
    s.queue.push(ok("a"), ok());
    c.connected();
    await flush();
    expect(s.visible).toBe(true);
    expect(item.text).toBe("$(inbox) 1 waiting");
    live()[0]?.fn();
    await flush();
    expect(s.visible).toBe(false);
  });

  it("first read after connect announces one summary", async () => {
    const { s, c, flush } = setup();
    s.queue.push(ok("a", "b"));
    c.connected();
    await flush();
    expect(s.notices).toEqual([{ kind: "summary", count: 2 }]);
  });

  it("a new proposal announces once", async () => {
    const { s, c, live, flush } = setup();
    s.queue.push(ok("a"), ok("a", "b"), ok("a", "b"));
    c.connected();
    await flush();
    live()[0]?.fn();
    await flush();
    live()[0]?.fn();
    await flush();
    expect(s.notices.map((n) => n.kind)).toEqual(["summary", "one"]);
  });

  it("notify off: nothing announced and no replay when turned back on", async () => {
    const { s, c, live, flush } = setup({ notify: false });
    s.queue.push(ok("a"), ok("a", "b"), ok("a", "b"));
    c.connected();
    await flush();
    live()[0]?.fn();
    await flush();
    expect(s.notices).toEqual([]);
    s.notify = true;
    c.settingChanged();
    await flush();
    expect(s.notices).toEqual([]);
  });

  it("item off but notify on: still polls, item hidden at once on the setting change", async () => {
    const { s, c, live, flush } = setup();
    s.queue.push(ok("a"));
    c.connected();
    await flush();
    expect(s.visible).toBe(true);
    s.showItem = false;
    c.settingChanged();
    expect(s.visible).toBe(false);
    await flush();
    expect(live()).toHaveLength(1);
    s.queue.push(ok("a", "b"));
    live()[0]?.fn();
    await flush();
    expect(s.visible).toBe(false);
    expect(s.notices.at(-1)?.kind).toBe("one");
  });

  it("both settings off stops polling", async () => {
    const { s, c, live, flush } = setup();
    c.connected();
    await flush();
    s.showItem = false;
    s.notify = false;
    c.settingChanged();
    await flush();
    expect(live()).toEqual([]);
  });

  it("reconnect resets seen ids and the first-read rule", async () => {
    const { s, c, flush } = setup();
    s.queue.push(ok("a"), ok("a"));
    c.connected();
    await flush();
    c.disconnected();
    expect(s.visible).toBe(false);
    c.connected();
    await flush();
    expect(s.notices).toEqual([
      { kind: "summary", count: 1 },
      { kind: "summary", count: 1 },
    ]);
    expect(s.clears).toBe(3);
  });

  it("disconnected stops polling", async () => {
    const { c, live, flush } = setup();
    c.connected();
    await flush();
    c.disconnected();
    expect(live()).toEqual([]);
  });

  it("unsupported stops polling and hides", async () => {
    const { s, c, live, flush } = setup();
    s.queue.push({ kind: "unsupported", message: "no" });
    c.connected();
    await flush();
    expect(live()).toEqual([]);
    expect(s.visible).toBe(false);
  });

  it("a read from an older connection is dropped", async () => {
    const { s, c, flush } = setup();
    s.hold = true;
    c.connected();
    c.disconnected();
    s.connected = true;
    s.held?.(ok("a"));
    await flush();
    expect(s.visible).toBe(false);
    expect(s.notices).toEqual([]);
  });

  it("readNow reads fresh past the backoff, renders and observes", async () => {
    const { s, c, flush } = setup();
    s.queue.push(ok(), ok("a"));
    c.connected();
    await flush();
    const r = await c.readNow();
    expect(r.kind).toBe("ok");
    expect(s.gets.at(-1)).toEqual({ maxAgeMs: 5_000, ignoreBackoff: true });
    expect(s.visible).toBe(true);
    expect(s.notices).toEqual([{ kind: "one", proposal: p("a"), total: 1 }]);
  });

  it("readNow while disconnected reads nothing", async () => {
    const { s, c } = setup({ connected: false });
    expect(await c.readNow()).toEqual({ kind: "disconnected" });
    expect(s.gets).toEqual([]);
  });

  it("readNow({ fresh: true }) reads past the cache", async () => {
    const { s, c, flush } = setup();
    c.connected();
    await flush();
    await c.readNow({ fresh: true });
    expect(s.gets.at(-1)).toEqual({ maxAgeMs: 0, ignoreBackoff: true });
  });
});

describe("approvals.changed", () => {
  const ev = { pending: 1, nextExpiresAt: T0 + 3_600_000 };

  it("a burst of events is one read, after the debounce", async () => {
    const { s, c, pending, flush } = setup();
    c.connected();
    await flush();
    const before = s.gets.length;
    c.changed(ev);
    c.changed(ev);
    const debounces = pending().filter((t) => t.ms === APPROVALS_EVENT_DEBOUNCE_MS);
    expect(debounces).toHaveLength(1);
    expect(APPROVALS_EVENT_DEBOUNCE_MS).toBe(500);
    debounces[0]?.fn();
    await flush();
    expect(s.gets.slice(before)).toEqual([{ maxAgeMs: 0 }]);
  });

  it("the first event slows the poll to ten minutes; a new connection starts fast again", async () => {
    const { c, live, flush } = setup();
    c.connected();
    await flush();
    c.changed(ev);
    expect(live().map((t) => t.ms)).toEqual([APPROVALS_SLOW_POLL_MS]);
    expect(APPROVALS_SLOW_POLL_MS).toBe(600_000);
    c.changed(ev);
    expect(live()).toHaveLength(1);
    c.connected();
    await flush();
    expect(live().map((t) => t.ms)).toEqual([APPROVALS_POLL_MS]);
  });

  it("an event while inactive does nothing", async () => {
    const { s, c, pending, live } = setup({ connected: false });
    c.changed(ev);
    expect([pending(), live(), s.gets]).toEqual([[], [], []]);
  });

  it("a read schedules another just after the earliest waiting proposal lapses", async () => {
    const { s, c, pending, flush } = setup();
    const soon: ApprovalProposal = { ...p("a"), expiresAt: T0 + 120_000 };
    s.queue.push({ kind: "ok", proposals: [p("b"), soon], at: T0 });
    c.connected();
    await flush();
    const expiry = pending().filter((t) => t.ms !== APPROVALS_EVENT_DEBOUNCE_MS);
    expect(expiry.map((t) => t.ms)).toEqual([120_000 + APPROVALS_EXPIRY_MARGIN_MS]);
    expiry[0]?.fn();
    await flush();
    expect(s.gets.at(-1)).toEqual({ maxAgeMs: 0 });
    expect(pending()).toEqual([]);
  });

  it("an empty queue schedules no expiry read, and a newer read replaces an older schedule", async () => {
    const { s, c, pending, live, flush } = setup();
    s.queue.push(ok("a"), ok());
    c.connected();
    await flush();
    expect(pending()).toHaveLength(1);
    live()[0]?.fn();
    await flush();
    expect(pending()).toEqual([]);
  });

  it("disconnecting drops a pending debounce and expiry read", async () => {
    const { s, c, pending, flush } = setup();
    s.queue.push(ok("a"));
    c.connected();
    await flush();
    c.changed(ev);
    expect(pending()).toHaveLength(2);
    c.disconnected();
    expect(pending()).toEqual([]);
  });
});
