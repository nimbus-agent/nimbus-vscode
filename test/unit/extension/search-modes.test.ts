// The search modes and the preview opened beside the picker.

import { describe, expect, test, vi } from "vitest";
import {
  TabInputText,
  ThemeIcon,
  Uri,
  ViewColumn,
  window as vscodeWindow,
  workspace as vscodeWorkspace,
} from "vscode";
import { DIAGNOSTIC_COMMANDS } from "../../../src/diagnostics/actions.js";
import { activateWithDeps, createSearchPreview } from "../../../src/extension.js";
import type { Logger } from "../../../src/logging.js";
import type { RankedResult } from "../../../src/search.js";
import { renderSearchPreview } from "../../../src/search-preview.js";
import { window as stubWindow } from "../vscode-stub.js";
import { cmd, deferred, flush, makeFixture, waitForConnect } from "./activation-fixture.js";
import { makeFakeClient } from "./fake-gateway-client.js";
import type { FakeQuickPick } from "./fake-quick-pick.js";

describe("search modes and the preview", () => {
  const HIT = { name: "a.ts", service: "github", semanticSnippet: "hello\nworld", score: 1 };

  async function openSearch(
    command: string,
    fixture: Parameters<typeof makeFixture>[0] = {},
    ...args: unknown[]
  ): Promise<{ f: ReturnType<typeof makeFixture>; qp: FakeQuickPick; calls: unknown[] }> {
    const calls: unknown[] = [];
    const f = makeFixture({
      searchDebounceMs: 0,
      openSource: async () => undefined,
      openClient: makeFakeClient({
        searchRanked: async (p: unknown) => {
          calls.push(p);
          return [HIT];
        },
      } as never),
      ...fixture,
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, command)(...args);
    const qp = f.quickPicks[0];
    if (qp === undefined) throw new Error("no quick pick opened");
    return { f, qp, calls };
  }

  async function searchWithHit(): Promise<{
    f: ReturnType<typeof makeFixture>;
    qp: FakeQuickPick;
    hit: { pickKind: string; result: RankedResult };
  }> {
    const { f, qp } = await openSearch("nimbus.search");
    qp.setValueAndFire("auth");
    await flush();
    const hit = qp.items[0] as { pickKind: string; result: RankedResult } | undefined;
    if (hit?.pickKind !== "result") throw new Error("no result row");
    return { f, qp, hit };
  }

  const iconOf = (b: unknown): string | undefined =>
    ((b as { iconPath?: unknown }).iconPath as ThemeIcon | undefined)?.id;
  // A mode's own buttons sit ahead of Preview, so find it by its icon.
  const previewButtonOf = (qp: FakeQuickPick): unknown =>
    qp.buttons.find((b) => iconOf(b) === "eye" || iconOf(b) === "eye-closed");

  const TOKENS = "type:string foo";
  test.each([
    [
      "Search Selection",
      "nimbus.searchSelection",
      { activeEditor: { text: TOKENS, selectionText: TOKENS, empty: false } },
      undefined,
    ],
    [
      "Find related (selection)",
      "nimbus.findRelated",
      { activeEditor: { text: TOKENS, selectionText: TOKENS, empty: false } },
      undefined,
    ],
    [
      "Find related (index row)",
      "nimbus.findRelatedFromIndex",
      {},
      { payload: { id: "1", name: TOKENS, service: "gdrive" } },
    ],
    [
      "prior occurrences",
      DIAGNOSTIC_COMMANDS.priorOccurrences,
      {},
      { context: {}, fullText: "", query: TOKENS, documentPath: "/p/a.ts" },
    ],
  ])("plain mode ignores tokens: %s", async (_label, command, fixture, arg) => {
    const { qp, calls } = await openSearch(command, fixture, arg);
    await flush();
    const sent = calls[0] as Record<string, unknown> | undefined;
    expect(sent?.["name"]).toBe(TOKENS);
    expect(sent !== undefined && "itemType" in sent).toBe(false);
    // Plain mode carries only the Preview button.
    expect(qp.buttons).toHaveLength(1);
    expect(iconOf(qp.buttons[0])).toBe("eye");
  });

  test("search mode carries the Preview button, on by default", async () => {
    const { qp } = await openSearch("nimbus.search");
    expect(qp.buttons.map(iconOf)).toContain("eye");
  });

  describe("with fake timers", () => {
    test("a highlighted result is previewed once, 150 ms later", async () => {
      const { f, qp, hit } = await searchWithHit();
      vi.useFakeTimers();
      try {
        qp.setActive([hit]);
        await vi.advanceTimersByTimeAsync(149);
        expect(f.preview.shows).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(f.preview.shows).toEqual([renderSearchPreview(hit.result, Date.now())]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(f.preview.shows).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    test("a status row is never previewed, and cancels a pending preview", async () => {
      const { f, qp, hit } = await searchWithHit();
      vi.useFakeTimers();
      try {
        qp.setActive([hit]);
        await vi.advanceTimersByTimeAsync(100);
        qp.setActive([{ pickKind: "status", label: "No matching index records" }]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(f.preview.shows).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    test("hiding cancels a pending preview and closes the preview tab", async () => {
      const { f, qp, hit } = await searchWithHit();
      vi.useFakeTimers();
      try {
        qp.setActive([hit]);
        qp.hide();
        await vi.advanceTimersByTimeAsync(1000);
        expect(f.preview.shows).toEqual([]);
        expect(f.preview.closes).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  test("accepting a row closes the preview", async () => {
    const { f, qp, hit } = await searchWithHit();
    qp.accept([hit]);
    await flush();
    expect(qp.disposed).toBe(true);
    expect(f.preview.closes).toBe(1);
  });

  test("accepting a row with no source to open closes the preview too", async () => {
    const { f, qp, hit } = await searchWithHit();
    qp.accept([{ ...hit, canOpen: false }]);
    await flush();
    expect(f.infoMessages.some((m) => m.startsWith("No source to open"))).toBe(true);
    expect(qp.disposed).toBe(true);
    expect(f.preview.closes).toBe(1);
  });

  test("the Preview button toggles, persists, closes when off and shows at once when on", async () => {
    const { f, qp, hit } = await searchWithHit();
    qp.setActive([hit]);
    qp.triggerTitleButton(previewButtonOf(qp));
    expect(f.ctx.globalState.get("nimbus.search.preview")).toBe(false);
    expect(f.preview.closes).toBe(1);
    expect(qp.buttons.map(iconOf)).toEqual(["filter", "star-empty", "eye-closed"]);
    // Off: a highlight previews nothing.
    qp.setActive([hit]);
    await new Promise((r) => setTimeout(r, 200));
    expect(f.preview.shows).toEqual([]);
    // On again: the current row is previewed immediately, without a debounce.
    qp.triggerTitleButton(previewButtonOf(qp));
    expect(f.ctx.globalState.get("nimbus.search.preview")).toBe(true);
    expect(f.preview.shows).toHaveLength(1);
    expect(qp.buttons.map(iconOf)).toEqual(["filter", "star-empty", "eye"]);
  });

  test("a stored off is honoured by the next picker", async () => {
    const { f, qp } = await searchWithHit();
    qp.triggerTitleButton(previewButtonOf(qp));
    qp.hide();
    await cmd(f, "nimbus.search")();
    const next = f.quickPicks[1];
    expect(next?.buttons.map(iconOf)).toEqual(["filter", "star-empty", "eye-closed"]);
  });

  test("a title button the picker did not create does nothing", async () => {
    const { f, qp } = await searchWithHit();
    qp.triggerTitleButton({ iconPath: new ThemeIcon("eye"), tooltip: "lookalike" });
    expect(f.ctx.globalState.get("nimbus.search.preview")).toBeUndefined();
    expect(f.preview.closes).toBe(0);
  });
});

describe("createSearchPreview", () => {
  const silentLog = (): Logger => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  });

  test("one fixed URI for every item; a plain-text preview tab that keeps focus", async () => {
    const register = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    const open = vi.spyOn(vscodeWorkspace, "openTextDocument");
    const showDoc = vi.spyOn(vscodeWindow, "showTextDocument");
    try {
      const ctx = { subscriptions: [] as Array<{ dispose(): void }> };
      const preview = createSearchPreview(ctx, silentLog());
      await preview.show("first");
      await preview.show("second");
      expect(register).toHaveBeenCalledTimes(1);
      const uris = open.mock.calls.map((c) => String(c[0]));
      expect(uris).toHaveLength(2);
      expect(uris[0]).toBe(uris[1]);
      expect(uris[0]).toMatch(/^nimbus-search-preview(-\d+)?:\/Search preview\.txt$/);
      expect(showDoc.mock.calls[0]?.[1]).toEqual({
        preview: true,
        preserveFocus: true,
        viewColumn: ViewColumn.Active,
      });
      const provider = register.mock.calls[0]?.[1] as {
        provideTextDocumentContent(uri: unknown): string;
      };
      expect(provider.provideTextDocumentContent(open.mock.calls[0]?.[0])).toBe("second");
      expect(ctx.subscriptions.length).toBeGreaterThan(0);
    } finally {
      register.mockRestore();
      open.mockRestore();
      showDoc.mockRestore();
    }
  });

  test("an already-visible preview is refreshed in place, not reopened", async () => {
    const register = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    const open = vi.spyOn(vscodeWorkspace, "openTextDocument");
    const showDoc = vi.spyOn(vscodeWindow, "showTextDocument");
    try {
      const preview = createSearchPreview({ subscriptions: [] }, silentLog());
      await preview.show("first");
      const uri = open.mock.calls[0]?.[0] as { toString(): string };
      const provider = register.mock.calls[0]?.[1] as {
        onDidChange(cb: (u: unknown) => void): unknown;
        provideTextDocumentContent(uri: unknown): string;
      };
      const changed: string[] = [];
      provider.onDidChange((u) => changed.push(String(u)));
      stubWindow.visibleTextEditors = [{ document: { uri } }];
      await preview.show("second");
      expect(showDoc).toHaveBeenCalledTimes(1);
      expect(changed).toEqual([uri.toString()]);
      expect(provider.provideTextDocumentContent(uri)).toBe("second");
    } finally {
      stubWindow.visibleTextEditors = [];
      register.mockRestore();
      open.mockRestore();
      showDoc.mockRestore();
    }
  });

  test("close closes only its own unpinned preview tab", async () => {
    const open = vi.spyOn(vscodeWorkspace, "openTextDocument");
    const saved = stubWindow.tabGroups;
    try {
      const preview = createSearchPreview({ subscriptions: [] }, silentLog());
      await preview.show("x");
      const uri = open.mock.calls[0]?.[0] as Uri;
      const mine = { input: new TabInputText(uri), isPreview: true, isPinned: false };
      const kept = { input: new TabInputText(uri), isPreview: false, isPinned: false };
      const pinned = { input: new TabInputText(uri), isPreview: true, isPinned: true };
      const other = {
        input: new TabInputText(Uri.parse("file:///other.txt")),
        isPreview: true,
        isPinned: false,
      };
      const notText = { input: { uri }, isPreview: true, isPinned: false };
      const close = vi.fn(async (_t: unknown) => true);
      stubWindow.tabGroups = {
        all: [{ tabs: [kept, other] }, { tabs: [pinned, notText, mine] }],
        close,
      };
      await preview.close();
      expect(close.mock.calls.map((c) => c[0])).toEqual([mine]);
    } finally {
      stubWindow.tabGroups = saved;
      open.mockRestore();
    }
  });

  test("with enablePreview off, close also closes its own non-preview tab, never a pinned one", async () => {
    const open = vi.spyOn(vscodeWorkspace, "openTextDocument");
    const config = vi.spyOn(vscodeWorkspace, "getConfiguration").mockImplementation(((
      section: string,
    ) => ({
      get: (key: string, dflt?: unknown) =>
        section === "workbench.editor" && key === "enablePreview" ? false : dflt,
    })) as never);
    const saved = stubWindow.tabGroups;
    try {
      const preview = createSearchPreview({ subscriptions: [] }, silentLog());
      await preview.show("x");
      const uri = open.mock.calls[0]?.[0] as Uri;
      // VS Code ignores preview:true with enablePreview off: the tab is not a preview.
      const mine = { input: new TabInputText(uri), isPreview: false, isPinned: false };
      const pinned = { input: new TabInputText(uri), isPreview: false, isPinned: true };
      const other = {
        input: new TabInputText(Uri.parse("file:///other.txt")),
        isPreview: false,
        isPinned: false,
      };
      const close = vi.fn(async (_t: unknown) => true);
      stubWindow.tabGroups = { all: [{ tabs: [pinned, other, mine] }], close };
      await preview.close();
      expect(close.mock.calls.map((c) => c[0])).toEqual([mine]);
    } finally {
      stubWindow.tabGroups = saved;
      config.mockRestore();
      open.mockRestore();
    }
  });

  test("close swallows a rejecting close, and is a no-op without tabGroups", async () => {
    const open = vi.spyOn(vscodeWorkspace, "openTextDocument");
    const saved = stubWindow.tabGroups;
    try {
      const log = silentLog();
      const preview = createSearchPreview({ subscriptions: [] }, log);
      await preview.show("x");
      const uri = open.mock.calls[0]?.[0] as Uri;
      stubWindow.tabGroups = {
        all: [{ tabs: [{ input: new TabInputText(uri), isPreview: true, isPinned: false }] }],
        close: async () => {
          throw new Error("tab gone");
        },
      };
      await expect(preview.close()).resolves.toBeUndefined();
      expect(log.debug).toHaveBeenCalled();
      stubWindow.tabGroups = undefined;
      await expect(preview.close()).resolves.toBeUndefined();
    } finally {
      stubWindow.tabGroups = saved;
      open.mockRestore();
    }
  });
  test("a close during an in-flight show waits for the tab, then closes it", async () => {
    const opened = deferred<undefined>();
    const open = vi.spyOn(vscodeWorkspace, "openTextDocument");
    const showDoc = vi.spyOn(vscodeWindow, "showTextDocument");
    const saved = stubWindow.tabGroups;
    try {
      const close = vi.fn(async (_t: unknown) => true);
      const tabs: Array<{ input: unknown; isPreview: boolean; isPinned: boolean }> = [];
      stubWindow.tabGroups = { all: [{ tabs }], close };
      showDoc.mockImplementation((async () => {
        await opened.promise;
        const uri = open.mock.calls[0]?.[0] as Uri;
        tabs.push({ input: new TabInputText(uri), isPreview: true, isPinned: false });
        return undefined;
      }) as never);
      const preview = createSearchPreview({ subscriptions: [] }, silentLog());
      const showing = preview.show("x");
      const closing = preview.close();
      await flush();
      expect(close).not.toHaveBeenCalled();
      opened.resolve(undefined);
      await showing;
      await closing;
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      stubWindow.tabGroups = saved;
      open.mockRestore();
      showDoc.mockRestore();
    }
  });
});
