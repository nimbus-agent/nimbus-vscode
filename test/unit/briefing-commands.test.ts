import type { BriefingRun, BriefingRunSummary, BriefingStatusResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { BriefingClientLike } from "../../src/briefing/client.js";
import { BRIEFING_METHODS, BRIEFING_UNSUPPORTED } from "../../src/briefing/client.js";
import { type BriefingCommandDeps, createBriefingCommands } from "../../src/briefing/commands.js";
import { briefingPickItems } from "../../src/briefing/pick.js";
import { briefingTitle, noRunMessage, renderBriefing } from "../../src/briefing/render.js";
import type { CommandUi } from "../../src/command-ui.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { codeUnitCompare } from "../../src/services/repo-urn.js";
import { formatLocalDateTime } from "../../src/sidebar/relative-time.js";

const NOW = new Date(2026, 11, 15, 10, 0, 0).getTime();
const AT = new Date(2026, 11, 15, 7, 30, 0).getTime();
const SENTINEL = "SENTINEL_HEADLINE_xyz";
const MD_SENTINEL = "SENTINEL_MARKDOWN_abc";

const rpc = (code: number, message: string): Error => Object.assign(new Error(message), { code });

function summary(over: Record<string, unknown> = {}): BriefingRunSummary {
  return {
    id: "br_1",
    firedAt: AT,
    firedBy: "schedule",
    status: "ok",
    headline: "A busy day",
    counts: null,
    toastOutcome: null,
    slotAt: null,
    errorMsg: null,
    ...over,
  } as BriefingRunSummary;
}
const run = (over: Record<string, unknown> = {}): BriefingRun =>
  ({ ...summary(), markdown: "# Today", ...over }) as BriefingRun;
const status = (over: Record<string, unknown> = {}): BriefingStatusResult =>
  ({
    enabled: true,
    schedule: "07:30",
    tz: "UTC",
    sections: [],
    retentionDays: 14,
    nextFireMs: null,
    lastRun: null,
    deadlines: {
      enabled: false,
      leadHours: 0,
      quietHours: 0,
      lastScanMs: null,
      lastCandidateCount: null,
      lastNoticeCount: null,
    },
    sources: [],
    toastDelivers: true,
    demo: false,
    ...over,
  }) as BriefingStatusResult;

type Step = unknown; // a result, or an Error to throw

function setup(
  o: {
    latest?: Step[];
    list?: Step[];
    get?: Step[];
    status?: Step[];
    picks?: string[]; // run ids, "ESC" for escape
    buttons?: string[];
    connected?: boolean;
    openFails?: boolean;
    holdInfo?: boolean;
  } = {},
) {
  const q = {
    latest: [...(o.latest ?? [])],
    list: [...(o.list ?? [])],
    get: [...(o.get ?? [])],
    status: [...(o.status ?? [status()])],
  };
  const calls: string[] = [];
  const listParams: unknown[] = [];
  const picks = [...(o.picks ?? [])];
  const buttons = [...(o.buttons ?? [])];
  const opened: Array<[string, string]> = [];
  const messages: Array<[string, string, string[]]> = [];
  const progress: string[] = [];
  const pickLabels: Array<Array<{ label: string; description?: string; detail?: string }>> = [];
  const logs: string[] = [];
  const next = (list: Step[], keep = false): unknown => {
    const v = keep ? list[0] : list.shift();
    if (v instanceof Error) throw v;
    return v;
  };
  const client: BriefingClientLike = {
    briefingLatest: async () => {
      calls.push("latest");
      return next(q.latest) as never;
    },
    briefingList: async (p) => {
      calls.push("list");
      listParams.push(p);
      return next(q.list) as never;
    },
    briefingGet: async (id) => {
      calls.push(`get:${id}`);
      return next(q.get) as never;
    },
    briefingStatus: async () => {
      calls.push("status");
      return next(q.status, q.status.length === 1) as never;
    },
  };
  let holdInfo: (() => void) | undefined;
  const msg =
    (kind: string) =>
    (m: string, ...items: string[]) => {
      messages.push([kind, m, items]);
      if (o.holdInfo === true && kind === "info" && m.startsWith("That briefing")) {
        return new Promise<string | undefined>((r) => {
          holdInfo = () => r(undefined);
        });
      }
      return Promise.resolve(items.length > 0 ? buttons.shift() : undefined);
    };
  const sink = (m: string) => {
    logs.push(m);
  };
  const deps: BriefingCommandDeps = {
    pick: (async (items: readonly { label: string; runId?: string }[]) => {
      pickLabels.push(items.map((i) => ({ ...i })));
      const id = picks.shift();
      return items.find((i) => i.runId === id);
    }) as CommandUi["pick"],
    input: async () => undefined,
    withProgress: async (title, body) => {
      progress.push(title);
      return body();
    },
    open: async (t, c) => {
      if (o.openFails === true) throw new Error("open broke");
      opened.push([t, c]);
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => NOW,
    safeUrl: () => undefined,
    log: { error: sink, warn: sink, info: sink, debug: sink },
    client: () => (o.connected === false ? undefined : client),
    latch: createUnsupportedLatch(),
  };
  return {
    cmds: createBriefingCommands(deps),
    deps,
    calls,
    listParams,
    opened,
    messages,
    progress,
    pickLabels,
    logs,
    releaseInfo: () => holdInfo?.(),
  };
}

describe("briefingPickItems", () => {
  it("labels, describes and details a run", () => {
    const [a, b, c] = briefingPickItems([
      summary({ id: "a", firedBy: "manual" }),
      summary({ id: "b", status: "skipped", errorMsg: "no sources", firedBy: "manual" }),
      summary({ id: "c", status: "failed", errorMsg: null }),
    ]);
    expect(a?.label).toBe(formatLocalDateTime(AT));
    expect(a?.description).toBe("run by hand");
    expect(a?.detail).toBe("A busy day");
    expect(b?.description).toBe("run by hand · skipped");
    expect(b?.detail).toBe("no sources");
    expect(c?.description).toBe("failed");
    expect(c?.detail).toBe("A busy day");
    expect(c?.runId).toBe("c");
  });
  it("falls back to the headline for a blank errorMsg and skips blank ids", () => {
    const items = briefingPickItems([
      summary({ id: "  " }),
      summary({ id: "", status: "failed" }),
      summary({ id: "x", status: "failed", errorMsg: "   " }),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]?.detail).toBe("A busy day");
  });
  it("clamps, flattens and defuses codicons", () => {
    const [i] = briefingPickItems([
      summary({ headline: `line one\nline $(x) ${"y".repeat(300)}` }),
    ]);
    expect(i?.detail).not.toContain("\n");
    expect(i?.detail).toContain("\\$(x)");
    expect((i?.detail ?? "").length).toBeLessThanOrEqual(82);
  });
  it("degrades on odd shapes", () => {
    expect(briefingPickItems(undefined as never)).toEqual([]);
    expect(briefingPickItems([null as never, summary({ id: 5 })])).toEqual([]);
  });
});

describe("showLatest", () => {
  it("reads latest and status together and opens the tab", async () => {
    const r = run();
    const s = status();
    const t = setup({ latest: [{ run: r }], status: [s] });
    await t.cmds.showLatest();
    expect(t.progress).toEqual(["Reading the briefing…"]);
    expect([...t.calls].sort(codeUnitCompare)).toEqual(["latest", "status"]);
    expect(t.opened).toEqual([
      [briefingTitle(AT), renderBriefing(r, s, { now: NOW, laterRunLine: true })],
    ]);
  });
  it("tells why when no run exists", async () => {
    const s = status({ nextFireMs: NOW + 3_600_000 });
    const t = setup({ latest: [{ run: null }], status: [s] });
    await t.cmds.showLatest();
    expect(t.opened).toEqual([]);
    expect(t.messages).toEqual([["info", noRunMessage(s, NOW), []]]);
  });
  it("renders without status when the status read fails, and logs it", async () => {
    const r = run();
    const t = setup({ latest: [{ run: r }], status: [rpc(-32000, "status boom")] });
    await t.cmds.showLatest();
    expect(t.opened[0]?.[1]).toBe(renderBriefing(r, undefined, { now: NOW, laterRunLine: true }));
    expect(t.logs.some((l) => l.includes("briefing.status") && l.includes("-32000"))).toBe(true);
  });
  it("uses the no-status wording when both latest is empty and status fails", async () => {
    const t = setup({ latest: [{ run: null }], status: [rpc(-32000, "x")] });
    await t.cmds.showLatest();
    expect(t.messages[0]).toEqual(["info", "No briefing has run yet.", []]);
  });
  it("offers Retry on a failed latest read and repeats it", async () => {
    const t = setup({
      latest: [rpc(-32000, "db locked"), { run: run() }],
      buttons: ["Retry"],
    });
    await t.cmds.showLatest();
    expect(t.messages[0]).toEqual([
      "error",
      "Nimbus could not read the briefing: db locked",
      ["Retry"],
    ]);
    expect(t.opened).toHaveLength(1);
    expect(t.calls.filter((c) => c === "latest")).toHaveLength(2);
  });
  it("stops when Retry is declined", async () => {
    const t = setup({ latest: [rpc(-32000, "db locked")], buttons: [] });
    await t.cmds.showLatest();
    expect(t.opened).toEqual([]);
    expect(t.calls.filter((c) => c === "latest")).toHaveLength(1);
  });
  it("clamps the message in the notification", async () => {
    const t = setup({ latest: [rpc(-32000, `a\n${"z".repeat(300)}`)] });
    await t.cmds.showLatest();
    const m = t.messages[0]?.[1] ?? "";
    expect(m).not.toContain("\n");
    expect(m.length).toBeLessThan(140);
  });
  it("latches on -32601 and shows the message", async () => {
    const t = setup({ latest: [rpc(-32601, "Method not found")] });
    await t.cmds.showLatest();
    expect(t.messages).toEqual([["warn", BRIEFING_UNSUPPORTED, []]]);
    for (const m of BRIEFING_METHODS) expect(t.deps.latch.get(m)).toBe(BRIEFING_UNSUPPORTED);
    t.calls.length = 0;
    await t.cmds.showLatest();
    expect(t.calls).toEqual([]);
  });
  it("answers a latched Gateway before any call, for both commands", async () => {
    const t = setup();
    for (const m of BRIEFING_METHODS) t.deps.latch.set(m, BRIEFING_UNSUPPORTED);
    await t.cmds.showLatest();
    await t.cmds.showEarlier();
    expect(t.calls).toEqual([]);
    expect(t.messages.map((m) => m[1])).toEqual([BRIEFING_UNSUPPORTED, BRIEFING_UNSUPPORTED]);
  });
  it("says so when disconnected", async () => {
    const t = setup({ connected: false });
    await t.cmds.showLatest();
    await t.cmds.showEarlier();
    expect(t.calls).toEqual([]);
    expect(t.messages.map((m) => m[1])).toEqual([
      "Nimbus: not connected to the Gateway.",
      "Nimbus: not connected to the Gateway.",
    ]);
  });
  it("does not offer Retry when the tab cannot be shown", async () => {
    const t = setup({ latest: [{ run: run() }], openFails: true });
    await t.cmds.showLatest();
    expect(t.messages).toHaveLength(1);
    expect(t.messages[0]?.[0]).toBe("error");
    expect(t.messages[0]?.[1]).toContain("arrived but could not be shown");
    expect(t.messages[0]?.[2]).toEqual([]);
    expect(t.calls.filter((c) => c === "latest")).toHaveLength(1);
  });
  it("does not offer Retry when a run of an odd shape cannot be rendered", async () => {
    const t = setup({ latest: [{ run: 5 as never }] });
    await t.cmds.showLatest();
    expect(t.messages.every((m) => m[2].length === 0)).toBe(true);
    expect(t.calls.filter((c) => c === "latest")).toHaveLength(1);
  });
  it("logs no headline or Markdown", async () => {
    const t = setup({
      latest: [{ run: run({ headline: SENTINEL, markdown: MD_SENTINEL }) }],
      status: [rpc(-32000, "status boom")],
      openFails: true,
    });
    await t.cmds.showLatest();
    for (const l of t.logs) {
      expect(l).not.toContain(SENTINEL);
      expect(l).not.toContain(MD_SENTINEL);
    }
  });
});

describe("showEarlier", () => {
  it("lists 30 and says so when there are no runs", async () => {
    const t = setup({ list: [{ runs: [] }] });
    await t.cmds.showEarlier();
    expect(t.progress).toEqual(["Reading the briefings…"]);
    expect(t.listParams).toEqual([{ limit: 30 }]);
    expect(t.messages).toEqual([["info", "No briefing has run yet.", []]]);
    expect(t.pickLabels).toEqual([]);
  });
  it("says so, with no pick, when every id is blank", async () => {
    const t = setup({ list: [{ runs: [summary({ id: "" })] }] });
    await t.cmds.showEarlier();
    expect(t.pickLabels).toEqual([]);
    expect(t.messages[0]?.[1]).toBe("No briefing has run yet.");
  });
  it("opens the picked run with no later-run line", async () => {
    const r = run({ id: "br_9", status: "ok" });
    const s = status({
      lastRun: summary({ id: "br_10", firedAt: AT + 1000, status: "failed", errorMsg: "x" }),
    });
    const t = setup({
      list: [{ runs: [summary({ id: "br_9" })] }],
      get: [{ run: r }],
      status: [s],
      picks: ["br_9"],
    });
    await t.cmds.showEarlier();
    expect(t.progress).toEqual(["Reading the briefings…", "Reading the briefing…"]);
    expect(t.calls).toEqual(["list", "get:br_9", "status"]);
    expect(t.opened).toEqual([
      [briefingTitle(AT), renderBriefing(r, s, { now: NOW, laterRunLine: false })],
    ]);
  });
  it("does nothing on Escape", async () => {
    const t = setup({ list: [{ runs: [summary()] }], picks: ["ESC"] });
    await t.cmds.showEarlier();
    expect(t.calls).toEqual(["list"]);
    expect(t.opened).toEqual([]);
    expect(t.messages).toEqual([]);
  });
  it("renders without status when the parallel status read fails", async () => {
    const r = run();
    const t = setup({
      list: [{ runs: [summary()] }],
      get: [{ run: r }],
      status: [rpc(-32000, "nope")],
      picks: ["br_1"],
    });
    await t.cmds.showEarlier();
    expect(t.opened[0]?.[1]).toBe(renderBriefing(r, undefined, { now: NOW, laterRunLine: false }));
  });
  it("reopens the pick, unawaited, when the run is no longer stored", async () => {
    const t = setup({
      list: [{ runs: [summary()] }, { runs: [summary()] }],
      get: [rpc(-32602, 'ERR_BRIEFING_NOT_FOUND: no briefing run "br_1"')],
      picks: ["br_1", "ESC"],
      holdInfo: true,
    });
    await t.cmds.showEarlier();
    expect(t.messages[0]).toEqual([
      "info",
      "That briefing is no longer stored; the Gateway keeps briefings for 14 days.",
      [],
    ]);
    expect(t.calls.filter((c) => c === "list")).toHaveLength(2);
    expect(t.pickLabels).toHaveLength(2);
    t.releaseInfo();
  });
  it("drops the retention clause when the status read failed", async () => {
    const t = setup({
      list: [{ runs: [summary()] }, { runs: [] }],
      get: [rpc(-32602, "ERR_BRIEFING_NOT_FOUND: gone")],
      status: [rpc(-32000, "nope")],
      picks: ["br_1"],
    });
    await t.cmds.showEarlier();
    expect(t.messages[0]).toEqual(["info", "That briefing is no longer stored.", []]);
  });
  it("labels manual, skipped and failed runs", async () => {
    const t = setup({
      list: [
        {
          runs: [
            summary({ id: "m", firedBy: "manual" }),
            summary({ id: "s", status: "skipped", errorMsg: "quiet" }),
            summary({ id: "f", status: "failed", errorMsg: "boom" }),
          ],
        },
      ],
      picks: ["ESC"],
    });
    await t.cmds.showEarlier();
    const [m, s, f] = t.pickLabels[0] ?? [];
    expect(m?.description).toBe("run by hand");
    expect(s?.description).toBe("skipped");
    expect(s?.detail).toBe("quiet");
    expect(f?.description).toBe("failed");
  });
  it("offers Retry on a failed list and repeats it", async () => {
    const t = setup({
      list: [rpc(-32000, "locked"), { runs: [] }],
      buttons: ["Retry"],
    });
    await t.cmds.showEarlier();
    expect(t.calls.filter((c) => c === "list")).toHaveLength(2);
    expect(t.messages[0]?.[1]).toBe("Nimbus could not read the briefing: locked");
  });
  it("does not send a picked id to a replaced connection", async () => {
    let swapped = false;
    const t = setup({ list: [{ runs: [summary()] }], picks: ["br_1"] });
    const original = t.deps.client;
    const other: BriefingClientLike = {
      briefingLatest: async () => ({ run: null }),
      briefingList: async () => ({ runs: [] }),
      briefingGet: async () => {
        throw new Error("must not be called");
      },
      briefingStatus: async () => status(),
    };
    const pick = t.deps.pick;
    t.deps.pick = ((...a: Parameters<typeof pick>) => {
      swapped = true;
      return pick(...a);
    }) as CommandUi["pick"];
    t.deps.client = () => (swapped ? other : original());
    const cmds = createBriefingCommands(t.deps);
    await cmds.showEarlier();
    expect(t.opened).toEqual([]);
    expect(t.messages[0]?.[0]).toBe("warn");
  });
  it("does not open a tab for an unreadable list of runs", async () => {
    const t = setup({ list: [{ runs: "nope" as never }] });
    await t.cmds.showEarlier();
    expect(t.messages[0]?.[1]).toBe("No briefing has run yet.");
  });
});

describe("logging", () => {
  it("logs the method and code of every failure, never a Gateway message for an unmapped one", async () => {
    const t = setup({ latest: [rpc(-32000, "SECRET_GATEWAY_TEXT")] });
    await t.cmds.showLatest();
    expect(t.logs.some((l) => l.includes("briefing.latest") && l.includes("-32000"))).toBe(true);
    for (const l of t.logs) expect(l).not.toContain("SECRET_GATEWAY_TEXT");
  });
  it("logs no exception text when the tab cannot be shown", async () => {
    const t = setup({ latest: [{ run: run() }], openFails: true });
    await t.cmds.showLatest();
    for (const l of t.logs) expect(l).not.toContain("open broke");
    expect(t.logs.some((l) => l.includes("could not be shown"))).toBe(true);
  });
  it("treats a null result as a shape problem, without Retry", async () => {
    const t = setup({ latest: [null] });
    await t.cmds.showLatest();
    expect(t.messages.every((m) => m[2].length === 0)).toBe(true);
    expect(t.calls.filter((c) => c === "latest")).toHaveLength(1);
    const u = setup({ list: [{ runs: [summary()] }], get: [null], picks: ["br_1"] });
    await u.cmds.showEarlier();
    expect(u.messages.every((m) => m[2].length === 0)).toBe(true);
    expect(u.calls.filter((c) => c.startsWith("get:"))).toHaveLength(1);
  });
  it("compares a picked id with the client that listed it, across a Retry", async () => {
    const a = setup({ list: [rpc(-32000, "locked")], buttons: ["Retry"], picks: ["br_1"] });
    const second: BriefingClientLike = {
      briefingLatest: async () => ({ run: null }),
      briefingList: async () => ({ runs: [summary()] }),
      briefingGet: async () => ({ run: run() }),
      briefingStatus: async () => status(),
    };
    const first = a.deps.client();
    let swapped = false;
    const errorFn = a.deps.error;
    a.deps.error = ((...x: Parameters<typeof errorFn>) => {
      swapped = true;
      return errorFn(...x);
    }) as CommandUi["error"];
    a.deps.client = () => (swapped ? second : first);
    await createBriefingCommands(a.deps).showEarlier();
    expect(a.opened).toHaveLength(1);
    expect(a.messages.some((m) => m[0] === "warn")).toBe(false);
  });
});

describe("PR #190 review: a recorded success with no latest briefing", () => {
  const okLast = (): BriefingStatusResult =>
    status({ lastRun: { ...summary(), firedAt: AT, status: "ok" } });
  it("reads the latest once more and opens it when it is there now", async () => {
    const r = run();
    const s = okLast();
    const t = setup({ latest: [{ run: null }, { run: r }], status: [s] });
    await t.cmds.showLatest();
    expect(t.calls.filter((c) => c === "latest")).toHaveLength(2);
    expect(t.calls.filter((c) => c === "status")).toHaveLength(1);
    expect(t.opened).toEqual([
      [briefingTitle(AT), renderBriefing(r, s, { now: NOW, laterRunLine: true })],
    ]);
    expect(t.messages).toEqual([]);
  });
  it("reads only once more, and then says what agrees with the status", async () => {
    const s = okLast();
    const t = setup({ latest: [{ run: null }, { run: null }, { run: run() }], status: [s] });
    await t.cmds.showLatest();
    expect(t.calls.filter((c) => c === "latest")).toHaveLength(2);
    expect(t.opened).toEqual([]);
    expect(t.messages).toEqual([["info", noRunMessage(s, NOW), []]]);
    expect(t.messages[0]?.[1]).not.toContain("has run yet");
  });
  it("does not read again when the last run did not succeed, or status is unknown", async () => {
    const failed = status({ lastRun: { ...summary(), status: "failed" } });
    const t = setup({ latest: [{ run: null }, { run: run() }], status: [failed] });
    await t.cmds.showLatest();
    expect(t.calls.filter((c) => c === "latest")).toHaveLength(1);
    expect(t.opened).toEqual([]);
    const u = setup({ latest: [{ run: null }, { run: run() }], status: [rpc(-32000, "x")] });
    await u.cmds.showLatest();
    expect(u.calls.filter((c) => c === "latest")).toHaveLength(1);
  });
  it("says the connection changed rather than re-read through a new client", async () => {
    const t = setup({ latest: [{ run: null }], status: [okLast()] });
    const second: BriefingClientLike = {
      briefingLatest: async () => {
        t.calls.push("latest:second");
        return { run: run() };
      },
      briefingList: async () => ({ runs: [] }),
      briefingGet: async () => ({ run: run() }),
      briefingStatus: async () => status(),
    };
    const first = t.deps.client();
    let reads = 0;
    const wp = t.deps.withProgress;
    t.deps.withProgress = (async (title: string, body: () => Promise<unknown>) => {
      const v = await wp(title, body);
      reads += 1;
      return v;
    }) as CommandUi["withProgress"];
    t.deps.client = () => (reads === 0 ? first : second);
    await createBriefingCommands(t.deps).showLatest();
    expect(t.calls).not.toContain("latest:second");
    expect(t.opened).toEqual([]);
    expect(t.messages).toEqual([
      ["warn", "The Gateway connection changed; run the command again.", []],
    ]);
  });
  it("shows the bad-shape error when the second read is odd", async () => {
    const t = setup({ latest: [{ run: null }, {}], status: [okLast()] });
    await t.cmds.showLatest();
    expect(t.messages).toEqual([
      ["error", "The Gateway sent a briefing reply this editor cannot read.", []],
    ]);
  });
});
