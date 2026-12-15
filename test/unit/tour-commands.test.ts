import type { TourPlanResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { CommandUi } from "../../src/command-ui.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { TOUR_METHOD, TOUR_NO_INDEX, TOUR_UNSUPPORTED } from "../../src/tour/client.js";
import { createTourCommands, TOUR_PROGRESS } from "../../src/tour/commands.js";
import { renderTour, TOUR_TITLE } from "../../src/tour/render.js";

const NOW = new Date(2026, 11, 15, 10, 0, 0).getTime();
const rpc = (code: number, message: string): Error => Object.assign(new Error(message), { code });
const PLAN = { t0: NOW, steps: [], more: [], skipped: [] } as unknown as TourPlanResult;

function setup(
  o: { steps?: unknown[]; connected?: boolean; openFails?: boolean; buttons?: string[] } = {},
) {
  const steps = [...(o.steps ?? [PLAN])];
  const buttons = [...(o.buttons ?? [])];
  const calls: unknown[] = [];
  const msgs: { level: string; text: string; items: string[] }[] = [];
  const opened: { title: string; body: string }[] = [];
  const logs: string[] = [];
  const progress: string[] = [];
  const latch = createUnsupportedLatch();
  const client = {
    tourPlan: async (p?: unknown) => {
      calls.push(p);
      const s = steps.shift();
      if (s instanceof Error) throw s;
      return s as TourPlanResult;
    },
  };
  const msg =
    (level: string) =>
    (text: string, ...items: string[]) => {
      msgs.push({ level, text, items });
      return Promise.resolve(items.length > 0 ? buttons.shift() : undefined);
    };
  const ui: CommandUi = {
    pick: () => Promise.resolve(undefined),
    input: () => Promise.resolve(undefined),
    withProgress: (t, b) => {
      progress.push(t);
      return b();
    },
    open: async (title, body) => {
      if (o.openFails) throw new Error("boom SECRET_OPEN");
      opened.push({ title, body });
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => NOW,
    safeUrl: () => undefined,
    log: {
      info: (s: string) => logs.push(s),
      error: (s: string) => logs.push(s),
      debug: (s: string) => logs.push(s),
      warn: (s: string) => logs.push(s),
    } as unknown as CommandUi["log"],
  };
  const cmds = createTourCommands({
    ...ui,
    client: () => (o.connected === false ? undefined : client),
    latch,
  });
  return { cmds, calls, msgs, opened, logs, progress, latch };
}

describe("tour commands", () => {
  it("sends exactly {} under the progress title and opens the tour tab", async () => {
    const t = setup();
    await t.cmds.show();
    expect(t.calls).toEqual([{}]);
    expect(t.progress).toEqual([TOUR_PROGRESS]);
    expect(TOUR_PROGRESS).toBe("Planning a tour of your index…");
    expect(t.opened).toEqual([{ title: TOUR_TITLE, body: renderTour(PLAN, NOW) }]);
    expect(TOUR_METHOD).toBe("tour.plan");
  });

  it("latches -32601 and says it again with no call", async () => {
    const t = setup({ steps: [rpc(-32601, "no such method")] });
    await t.cmds.show();
    expect(t.msgs.at(-1)).toMatchObject({ level: "warn", text: TOUR_UNSUPPORTED });
    expect(t.latch.get(TOUR_METHOD)).toBe(TOUR_UNSUPPORTED);
    await t.cmds.show();
    expect(t.calls).toHaveLength(1);
    expect(t.msgs.at(-1)?.text).toBe(TOUR_UNSUPPORTED);
  });

  it("-32603 says there is no index, is not latched, offers no Retry", async () => {
    const t = setup({ steps: [rpc(-32603, "db missing")] });
    await t.cmds.show();
    expect(t.msgs.at(-1)).toMatchObject({ text: TOUR_NO_INDEX, items: [] });
    expect(t.latch.get(TOUR_METHOD)).toBeUndefined();
    expect(t.opened).toHaveLength(0);
  });

  it("-32602 shows the clamped message with no Retry", async () => {
    const t = setup({ steps: [rpc(-32602, `bad ${"x".repeat(200)}`)] });
    await t.cmds.show();
    const m = t.msgs.at(-1);
    expect(m?.items).toEqual([]);
    expect(m?.text.startsWith("bad ")).toBe(true);
    expect(m?.text.length).toBeLessThanOrEqual(81);
  });

  it("another failure offers Retry, which calls again", async () => {
    const t = setup({ steps: [rpc(-32000, "flaky"), PLAN], buttons: ["Retry"] });
    await t.cmds.show();
    expect(t.msgs[0]?.text.startsWith("Nimbus could not plan a tour: ")).toBe(true);
    expect(t.msgs[0]?.items).toEqual(["Retry"]);
    expect(t.calls).toHaveLength(2);
    expect(t.opened).toHaveLength(1);
  });

  it("declining Retry stops", async () => {
    const t = setup({ steps: [rpc(-32000, "flaky")] });
    await t.cmds.show();
    expect(t.calls).toHaveLength(1);
    expect(t.opened).toHaveLength(0);
  });

  it("says so when disconnected", async () => {
    const t = setup({ connected: false });
    await t.cmds.show();
    expect(t.calls).toHaveLength(0);
    expect(t.msgs.at(-1)?.text).toBe("Nimbus: not connected to the Gateway.");
  });

  it("a rejecting open gets no Retry and no exception text in the log", async () => {
    const t = setup({ openFails: true });
    await t.cmds.show();
    expect(t.calls).toHaveLength(1);
    const m = t.msgs.at(-1);
    expect(m?.level).toBe("error");
    expect(m?.items).toEqual([]);
    expect(t.logs.join("\n")).not.toContain("SECRET_OPEN");
  });

  it("logs the method and code, not the message, for an unmapped error", async () => {
    const t = setup({ steps: [rpc(-32000, "SECRET_MSG")] });
    await t.cmds.show();
    expect(t.logs).toContain("tour.plan failed (code -32000)");
    expect(t.logs.join("\n")).not.toContain("SECRET_MSG");
  });
});
