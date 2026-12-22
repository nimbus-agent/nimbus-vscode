import type { TourPlanResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { CommandUi } from "../../src/command-ui.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { TOUR_METHOD, TOUR_NO_INDEX, TOUR_UNSUPPORTED } from "../../src/tour/client.js";
import {
  createTourCommands,
  ROOT_NOT_CONFIGURED,
  TOUR_PROGRESS,
  WHOLE_INDEX,
} from "../../src/tour/commands.js";
import { renderTour, TOUR_TITLE } from "../../src/tour/render.js";

const NOW = new Date(2026, 11, 15, 10, 0, 0).getTime();
const rpc = (code: number, message: string): Error => Object.assign(new Error(message), { code });
const PLAN = { t0: NOW, steps: [], more: [], skipped: [] } as unknown as TourPlanResult;

function setup(
  o: {
    steps?: unknown[];
    connected?: boolean;
    openFails?: boolean;
    buttons?: string[];
    /** What the connection becomes when a read fails: a new client, or none. */
    replaceOnFailure?: "client" | "none";
    /** What the connection becomes while a read succeeds: a new client, or none. */
    replaceOnSuccess?: "client" | "none";
    /** Folder 0's path, as the editor would send it. */
    folder?: string;
  } = {},
) {
  const steps = [...(o.steps ?? [PLAN])];
  const buttons = [...(o.buttons ?? [])];
  const calls: unknown[] = [];
  const msgs: { level: string; text: string; items: string[] }[] = [];
  const opened: { title: string; body: string }[] = [];
  const logs: string[] = [];
  const progress: string[] = [];
  const latch = createUnsupportedLatch();
  let current: unknown;
  const client = {
    tourPlan: async (p?: unknown) => {
      calls.push(p);
      const s = steps.shift();
      if (s instanceof Error) {
        if (o.replaceOnFailure === "client") current = { tourPlan: client.tourPlan };
        if (o.replaceOnFailure === "none") current = undefined;
        throw s;
      }
      if (o.replaceOnSuccess === "client") current = { tourPlan: client.tourPlan };
      if (o.replaceOnSuccess === "none") current = undefined;
      return s as TourPlanResult;
    },
  };
  current = o.connected === false ? undefined : client;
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
    client: () => current as typeof client | undefined,
    latch,
    folder: () => o.folder,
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

  it("-32602 with an empty message falls back to the could-not sentence", async () => {
    for (const message of ["", "  \u200B "]) {
      const t = setup({ steps: [rpc(-32602, message)] });
      await t.cmds.show();
      expect(t.msgs.at(-1)).toEqual({
        level: "error",
        text: "Nimbus could not plan a tour.",
        items: [],
      });
    }
  });

  it("clamps the Gateway's message in the log to one line of 500", async () => {
    for (const code of [-32602, -32603]) {
      const t = setup({ steps: [rpc(code, `a\nb ${"x".repeat(700)}`)] });
      await t.cmds.show();
      const line = t.logs.find((l) => l.startsWith("tour: "));
      expect(line).toBeDefined();
      expect(line).not.toContain("\n");
      expect(line?.length).toBeLessThanOrEqual("tour: ".length + 501);
    }
  });

  it.each([
    ["-32601", rpc(-32601, "nope from the old one")],
    ["-32000", rpc(-32000, "busy from the old one")],
    ["-32603", rpc(-32603, "db from the old one")],
  ])("a %s from a replaced connection is neither latched nor retried", async (_c, err) => {
    const t = setup({ steps: [err, PLAN], buttons: ["Retry"], replaceOnFailure: "client" });
    await t.cmds.show();
    expect(t.latch.get(TOUR_METHOD)).toBeUndefined();
    expect(t.calls).toHaveLength(1);
    expect(t.msgs).toEqual([
      {
        level: "warn",
        text: "The Gateway connection changed; run the command again.",
        items: [],
      },
    ]);
    expect(t.logs.join("\n")).not.toContain("the old one");
    expect(t.opened).toEqual([]);
  });

  it("a plan from a replaced connection is not rendered, and says the connection changed", async () => {
    const t = setup({ replaceOnSuccess: "client" });
    await t.cmds.show();
    expect(t.calls).toHaveLength(1);
    expect(t.opened).toEqual([]);
    expect(t.msgs).toEqual([
      {
        level: "warn",
        text: "The Gateway connection changed; run the command again.",
        items: [],
      },
    ]);
  });

  it("a plan that arrives after the connection dropped is not rendered either", async () => {
    const t = setup({ replaceOnSuccess: "none" });
    await t.cmds.show();
    expect(t.opened).toEqual([]);
    expect(t.msgs).toEqual([
      { level: "info", text: "Nimbus: not connected to the Gateway.", items: [] },
    ]);
  });

  it("a failure after the connection dropped says not connected", async () => {
    const t = setup({ steps: [rpc(-32000, "busy")], buttons: ["Retry"], replaceOnFailure: "none" });
    await t.cmds.show();
    expect(t.calls).toHaveLength(1);
    expect(t.msgs).toEqual([
      { level: "info", text: "Nimbus: not connected to the Gateway.", items: [] },
    ]);
  });

  it.each([
    ["null", null],
    ["a string", "a tour"],
    ["a number", 7],
  ])("a plan that is %s is the bad-shape error, with no tab and no Retry", async (_w, plan) => {
    const t = setup({ steps: [plan] });
    await t.cmds.show();
    expect(t.opened).toEqual([]);
    expect(t.msgs).toEqual([
      { level: "error", text: "The Gateway sent a tour this editor cannot read.", items: [] },
    ]);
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

  it("sends folder 0 as the root, and a scoped tour says which folder it is about", async () => {
    const scoped = { ...PLAN, root: "C:\\work\\app" } as TourPlanResult;
    const t = setup({ folder: "C:\\work\\app", steps: [scoped] });
    await t.cmds.show();
    expect(t.calls).toEqual([{ root: "C:\\work\\app" }]);
    expect(t.opened[0]?.body).toContain("`C:\\work\\app`");
    expect(t.opened[0]?.body).not.toContain("not about the folder open here");
  });

  it("an older Gateway that ignores the root gets the whole-index statement", async () => {
    const t = setup({ folder: "/work/app" });
    await t.cmds.show();
    expect(t.calls).toEqual([{ root: "/work/app" }]);
    expect(t.opened[0]?.body).toContain("not about the folder open here");
  });

  it("a folder under no configured root offers the whole-index tour, and it plans that", async () => {
    const refused = Object.assign(new Error("ERR_TOUR_ROOT_NOT_CONFIGURED: x"), {
      code: -32602,
      data: { code: "ERR_TOUR_ROOT_NOT_CONFIGURED" },
    });
    const t = setup({ folder: "/elsewhere", steps: [refused, PLAN], buttons: [WHOLE_INDEX] });
    await t.cmds.show();
    expect(t.msgs).toEqual([{ level: "info", text: ROOT_NOT_CONFIGURED, items: [WHOLE_INDEX] }]);
    expect(t.calls).toEqual([{ root: "/elsewhere" }, {}]);
    expect(t.opened).toHaveLength(1);
    expect(t.latch.get(TOUR_METHOD)).toBeUndefined();
    expect(t.logs.join("\n")).not.toContain("/elsewhere");
  });

  it("dismissing that offer plans nothing more and opens nothing", async () => {
    const refused = Object.assign(new Error("ERR_TOUR_ROOT_NOT_CONFIGURED: x"), {
      code: -32602,
      data: { code: "ERR_TOUR_ROOT_NOT_CONFIGURED" },
    });
    const t = setup({ folder: "/elsewhere", steps: [refused] });
    await t.cmds.show();
    expect(t.calls).toHaveLength(1);
    expect(t.opened).toEqual([]);
  });
});
