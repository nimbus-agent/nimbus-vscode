// Recent and saved searches in the picker.

import { describe, expect, test, vi } from "vitest";
import { ThemeIcon } from "vscode";
import { activateWithDeps } from "../../../src/extension.js";
import { commands as declaredCommands } from "../helpers/manifest.js";
import { cmd, flush, makeFixture, waitForConnect } from "./activation-fixture.js";
import { makeFakeClient } from "./fake-gateway-client.js";
import type { FakeQuickPick } from "./fake-quick-pick.js";

describe("recent and saved searches", () => {
  const HIT = { indexPrimaryKey: "i1", name: "a.ts", service: "github", itemType: "pr", score: 1 };
  const iconOf = (b: unknown): string | undefined =>
    ((b as { iconPath?: unknown }).iconPath as ThemeIcon | undefined)?.id;
  type Row = {
    pickKind: string;
    label: string;
    description?: string;
    query?: string;
    buttons?: readonly unknown[];
  };
  const rows = (qp: FakeQuickPick): Row[] => qp.items as Row[];
  const labels = (qp: FakeQuickPick): string[] => rows(qp).map((r) => r.label);
  const historyRow = (qp: FakeQuickPick, query: string): Row => {
    const r = rows(qp).find((x) => x.pickKind === "history" && x.query === query);
    if (r === undefined) throw new Error(`no history row for ${query}`);
    return r;
  };
  const rowButton = (row: Row, icon: string): unknown => {
    const b = row.buttons?.find((x) => iconOf(x) === icon);
    if (b === undefined) throw new Error(`no ${icon} button`);
    return b;
  };

  async function open(
    o: {
      recent?: string[];
      saved?: string[];
      debounceMs?: number;
      fixture?: Parameters<typeof makeFixture>[0];
      command?: string;
    } = {},
  ): Promise<{
    f: ReturnType<typeof makeFixture>;
    qp: FakeQuickPick;
    calls: Array<Record<string, unknown>>;
  }> {
    const calls: Array<Record<string, unknown>> = [];
    const f = makeFixture({
      searchDebounceMs: o.debounceMs ?? 0,
      openSource: async () => undefined,
      openClient: makeFakeClient({
        searchRanked: async (p: unknown) => {
          calls.push(p as Record<string, unknown>);
          return [HIT];
        },
      } as never),
      ...o.fixture,
    });
    if (o.recent !== undefined) await f.ctx.globalState.update("nimbus.search.recent", o.recent);
    if (o.saved !== undefined) await f.ctx.globalState.update("nimbus.search.saved", o.saved);
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, o.command ?? "nimbus.search")();
    await flush();
    const qp = f.quickPicks.at(-1);
    if (qp === undefined) throw new Error("no quick pick opened");
    return { f, qp, calls };
  }

  test("the empty box shows saved, then recent searches not also saved", async () => {
    const { qp, calls } = await open({
      saved: ["auth service:github"],
      recent: ["deploy since:7d", "AUTH SERVICE:GITHUB", "flaky"],
    });
    expect(labels(qp)).toEqual([
      "Saved",
      "$(star-full) auth service:github",
      "Recent",
      "$(history) deploy since:7d",
      "$(history) flaky",
    ]);
    expect(rows(qp).map((r) => r.pickKind)).toEqual([
      "separator",
      "history",
      "separator",
      "history",
      "history",
    ]);
    expect(
      rows(qp)
        .filter((r) => r.pickKind === "separator")
        .every((r) => (r as { kind?: number }).kind === -1),
    ).toBe(true);
    expect(historyRow(qp, "auth service:github").description).toBe("service github");
    expect(historyRow(qp, "deploy since:7d").description).toBe("last 7 days");
    expect(historyRow(qp, "flaky").description).toBe("");
    expect(calls).toEqual([]);
  });

  test("no history, no rows", async () => {
    const { qp } = await open();
    expect(qp.items).toEqual([]);
  });

  test("only saved: no Recent separator", async () => {
    const { qp } = await open({ saved: ["auth"] });
    expect(labels(qp)).toEqual(["Saved", "$(star-full) auth"]);
  });

  test("typing removes history rows at once", async () => {
    const { qp } = await open({ recent: ["flaky"], saved: ["auth"], debounceMs: 10_000 });
    expect(labels(qp)).toContain("Saved");
    qp.setValueAndFire("a");
    // The search debounce has not fired; the history rows must already be gone.
    expect(rows(qp).some((r) => r.pickKind === "history" || r.pickKind === "separator")).toBe(
      false,
    );
    qp.hide();
  });

  test("emptying the box brings the history rows back", async () => {
    const { qp } = await open({ recent: ["flaky"] });
    qp.setValueAndFire("auth");
    await flush();
    expect(rows(qp)[0]?.pickKind).toBe("result");
    qp.setValueAndFire("");
    await flush();
    expect(labels(qp)).toEqual(["Recent", "$(history) flaky"]);
  });

  test("accepting a history row runs it and keeps the picker open", async () => {
    const { qp, calls } = await open({ recent: ["auth service:github"], debounceMs: 10_000 });
    qp.accept([historyRow(qp, "auth service:github")]);
    await flush();
    expect(qp.value).toBe("auth service:github");
    expect(calls).toEqual([{ name: "auth", service: "github", limit: expect.any(Number) }]);
    expect(rows(qp)[0]?.pickKind).toBe("result");
    expect(qp.disposed).toBe(false);
    qp.hide();
  });

  test("accepting a history row clears the rows before the query lands", async () => {
    const { qp } = await open({ recent: ["auth"], debounceMs: 10_000 });
    qp.accept([historyRow(qp, "auth")]);
    // Synchronously: the search is in flight, and no stale history row is left
    // for a second Enter to pick.
    expect(qp.items).toEqual([]);
    await flush();
    expect(rows(qp)[0]?.pickKind).toBe("result");
    qp.hide();
  });

  test("Enter with typed text runs the typed query, never a stale history row", async () => {
    const { qp, calls } = await open({ recent: ["auth service:github"], debounceMs: 10_000 });
    // The box holds text, but the history row is still the selection (the
    // value change has not been seen yet).
    qp.value = "deploy";
    qp.accept([historyRow(qp, "auth service:github")]);
    await flush();
    expect(qp.value).toBe("deploy");
    expect(calls).toEqual([{ name: "deploy", limit: expect.any(Number) }]);
    expect(qp.disposed).toBe(false);
    qp.hide();
  });

  test("Enter with typed text runs it at once and cancels the pending debounce", async () => {
    const { qp, calls } = await open({ recent: ["auth"], debounceMs: 10_000 });
    const stale = historyRow(qp, "auth");
    vi.useFakeTimers();
    try {
      qp.setValueAndFire("deploy");
      qp.accept([stale]);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(calls).toEqual([{ name: "deploy", limit: expect.any(Number) }]);
      expect(qp.value).toBe("deploy");
    } finally {
      vi.useRealTimers();
    }
    qp.hide();
  });

  test("a saved row's close button removes it from saved and re-renders", async () => {
    const { f, qp } = await open({ saved: ["auth", "deploy"] });
    const row = historyRow(qp, "auth");
    qp.triggerButton(row, rowButton(row, "close"));
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.saved")).toEqual(["deploy"]);
    expect(labels(qp)).toEqual(["Saved", "$(star-full) deploy"]);
    expect(qp.disposed).toBe(false);
  });

  test("a recent row's star saves it and its close forgets it", async () => {
    const { f, qp } = await open({ recent: ["auth", "deploy"] });
    const auth = historyRow(qp, "auth");
    qp.triggerButton(auth, rowButton(auth, "star-empty"));
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.saved")).toEqual(["auth"]);
    expect(labels(qp)).toEqual(["Saved", "$(star-full) auth", "Recent", "$(history) deploy"]);
    const deploy = historyRow(qp, "deploy");
    qp.triggerButton(deploy, rowButton(deploy, "close"));
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toEqual(["auth"]);
    expect(labels(qp)).toEqual(["Saved", "$(star-full) auth"]);
  });

  test("item buttons dispatch by identity: a lookalike does nothing", async () => {
    const { f, qp } = await open({ recent: ["auth"] });
    const row = historyRow(qp, "auth");
    qp.triggerButton(row, { iconPath: new ThemeIcon("close"), tooltip: "Remove" });
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toEqual(["auth"]);
  });

  test("saving a recent row at the limit says so", async () => {
    const saved = Array.from({ length: 50 }, (_, i) => `q${i}`);
    const { f, qp } = await open({ recent: ["auth"], saved });
    const row = historyRow(qp, "auth");
    qp.triggerButton(row, rowButton(row, "star-empty"));
    await flush();
    expect(f.infoMessages).toEqual(["Nimbus: 50 saved searches is the limit — remove one first."]);
  });

  test("a rejected history update is logged at warn and the picker carries on", async () => {
    const { f, qp } = await open({ recent: ["auth"] });
    vi.spyOn(f.ctx.globalState, "update").mockRejectedValue(new Error("disk full"));
    const row = historyRow(qp, "auth");
    qp.triggerButton(row, rowButton(row, "close"));
    await flush();
    expect(f.outputAppendLines.some((l) => l.includes("[warn]") && l.includes("disk full"))).toBe(
      true,
    );
    expect(qp.disposed).toBe(false);
  });

  test("accepting a result records the trimmed query", async () => {
    const { f, qp } = await open();
    qp.setValueAndFire("  auth service:github ");
    await flush();
    qp.accept([rows(qp)[0]]);
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toEqual(["auth service:github"]);
  });

  test("a one-character query is not recorded", async () => {
    const { f, qp } = await open();
    qp.setValueAndFire(" a ");
    await flush();
    qp.accept([rows(qp)[0]]);
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toBeUndefined();
  });

  test("accepting a history row records nothing", async () => {
    const { f, qp } = await open({ saved: ["auth"] });
    qp.accept([historyRow(qp, "auth")]);
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toBeUndefined();
  });

  test("plain mode never records", async () => {
    const { f, qp } = await open({
      command: "nimbus.searchSelection",
      fixture: {
        activeEditor: { text: "auth flow", selectionText: "auth flow" },
        searchDebounceMs: 0,
      },
    });
    expect(rows(qp)[0]?.pickKind).toBe("result");
    qp.accept([rows(qp)[0]]);
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toBeUndefined();
  });

  test("the Attach to Ask button records the query", async () => {
    const { f, qp } = await open();
    qp.setValueAndFire("auth");
    await flush();
    const hit = rows(qp)[0] as Row;
    qp.triggerButton(hit, hit.buttons?.[0]);
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toEqual(["auth"]);
  });

  test("Clear Search History is declared, palette-visible, under Nimbus", () => {
    const entry = declaredCommands.find((c) => c.command === "nimbus.clearSearchHistory");
    expect(entry?.title).toBe("Clear Search History");
    expect(entry?.category).toBe("Nimbus");
  });

  test("Clear Search History with nothing recent says so", async () => {
    const { f } = await open({ saved: ["auth"] });
    await cmd(f, "nimbus.clearSearchHistory")();
    await flush();
    expect(f.infoMessages).toEqual(["Nimbus: there are no recent searches to clear."]);
    expect(f.warnMessages).toEqual([]);
  });

  test("Clear Search History with every recent search also saved says so", async () => {
    const { f } = await open({ recent: ["Auth"], saved: ["auth"] });
    await cmd(f, "nimbus.clearSearchHistory")();
    await flush();
    expect(f.infoMessages).toEqual(["Nimbus: there are no recent searches to clear."]);
    expect(f.warnMessages).toEqual([]);
  });

  test("Clear Search History confirms, then clears recent and keeps saved", async () => {
    const { f } = await open({
      recent: ["deploy", "AUTH", "flaky"],
      saved: ["auth"],
      fixture: { warnMessageClicks: ["Clear"], searchDebounceMs: 0 },
    });
    await cmd(f, "nimbus.clearSearchHistory")();
    await flush();
    // The count matches the Recent rows shown: "AUTH" is listed under Saved.
    expect(f.deps.window.showWarningMessage).toHaveBeenCalledWith(
      "Clear 2 recent searches? Saved searches are kept.",
      { modal: true },
      "Clear",
    );
    expect(f.ctx.globalState.get("nimbus.search.recent")).toEqual([]);
    expect(f.ctx.globalState.get("nimbus.search.saved")).toEqual(["auth"]);
  });

  test("dismissing the Clear confirmation keeps everything", async () => {
    const { f } = await open({
      recent: ["deploy"],
      fixture: { warnMessageClicks: [undefined], searchDebounceMs: 0 },
    });
    await cmd(f, "nimbus.clearSearchHistory")();
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toEqual(["deploy"]);
  });
});
