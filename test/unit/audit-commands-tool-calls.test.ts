// Show Tool Calls.

import { describe, expect, test, vi } from "vitest";
import type { SessionSummary } from "../../src/sidebar/sessions.js";
import { byLabel, call, DAY, harness, NOW, session } from "./helpers/audit-commands-harness.js";

describe("tool calls", () => {
  const FILE = { relative: "src/a.ts", absolute: "/w/src/a.ts", basename: "a.ts" };

  const row = (s: Partial<SessionSummary> = {}) => ({
    label: "x",
    contextValue: "nimbusSession",
    payload: session(s),
  });

  test("a row payload reads that session with no Quick Pick", async () => {
    const h = harness();
    await h.commands["nimbus.showToolCalls"](row());
    expect(h.window.showQuickPick).not.toHaveBeenCalled();
    expect(h.client.auditToolCalls).toHaveBeenCalledWith({ sessionId: "s1", limit: 100 });
    expect(h.openMarkdown.mock.calls[0]?.[0]).toBe("Tool calls — session s1.md");
    expect(h.window.withProgress.mock.calls[0]?.[0]).toEqual({
      location: 15,
      title: "Reading tool calls…",
      cancellable: true,
    });
  });

  test("an empty sessionId row reads nothing and says nothing", async () => {
    const h = harness();
    await h.commands["nimbus.showToolCalls"](row({ sessionId: "" }));
    expect(h.client.auditToolCalls).not.toHaveBeenCalled();
    expect(h.window.showQuickPick).not.toHaveBeenCalled();
    expect(h.window.showInformationMessage).not.toHaveBeenCalled();
    expect(h.window.showErrorMessage).not.toHaveBeenCalled();
  });

  test("the scope pick offers only the scopes that apply", async () => {
    const without = harness({ pick: () => undefined });
    await without.commands["nimbus.showToolCalls"]();
    expect(without.window.showQuickPick.mock.calls[0]?.[0].map((i) => i.label)).toEqual([
      "A session…",
      "All recent calls",
    ]);

    const emptyCurrent = harness({ pick: () => undefined, current: "" });
    await emptyCurrent.commands["nimbus.showToolCalls"]();
    expect(emptyCurrent.window.showQuickPick.mock.calls[0]?.[0].map((i) => i.label)).toEqual([
      "A session…",
      "All recent calls",
    ]);

    const all = harness({
      pick: () => undefined,
      current: "s9",
      activeFile: { relative: "src/a.ts", absolute: "/w/src/a.ts", basename: "a.ts" },
    });
    await all.commands["nimbus.showToolCalls"]();
    expect(all.window.showQuickPick.mock.calls[0]?.[0].map((i) => i.label)).toEqual([
      "The current chat session",
      "A session…",
      "Calls mentioning this file",
      "All recent calls",
    ]);
    expect(all.client.auditToolCalls).not.toHaveBeenCalled();
  });

  test("the current chat session reads that session", async () => {
    const h = harness({ pick: byLabel("The current chat session"), current: "s9" });
    await h.commands["nimbus.showToolCalls"]();
    expect(h.client.auditToolCalls).toHaveBeenCalledWith({ sessionId: "s9", limit: 100 });
  });

  test("A session… goes through the shared session picker", async () => {
    const h = harness({
      pick: byLabel("A session…", "Beta"),
      sessions: [
        session({ sessionId: "s1", title: "Alpha" }),
        session({ sessionId: "s2", title: "Beta" }),
      ],
    });
    await h.commands["nimbus.showToolCalls"]();
    expect(h.listSessions).toHaveBeenCalledTimes(1);
    expect(h.window.showQuickPick.mock.calls[1]?.[1]).toEqual({
      placeHolder: "Pick a session",
      matchOnDescription: true,
    });
    expect(h.client.auditToolCalls).toHaveBeenCalledWith({ sessionId: "s2", limit: 100 });
  });

  test("A session… with no sessions says so", async () => {
    const h = harness({ pick: byLabel("A session…"), sessions: [] });
    await h.commands["nimbus.showToolCalls"]();
    expect(h.window.showInformationMessage).toHaveBeenCalledWith("Nimbus: no sessions yet.", {});
    expect(h.client.auditToolCalls).not.toHaveBeenCalled();
  });

  test("All recent calls reads one page of 100 with no cap note", async () => {
    const auditToolCalls = vi.fn(async (..._a: unknown[]) => ({
      toolCalls: [call(1, null)],
      hasMore: true,
      nextCursor: { calledAt: NOW - 1000, id: 1 },
    }));
    const h = harness({ pick: byLabel("All recent calls"), client: { auditToolCalls } });
    await h.commands["nimbus.showToolCalls"]();
    expect(auditToolCalls).toHaveBeenCalledTimes(1);
    expect(auditToolCalls).toHaveBeenCalledWith({ limit: 100 });
    expect(h.openMarkdown.mock.calls[0]?.[0]).toBe("Tool calls — recent.md");
    expect(h.openMarkdown.mock.calls[0]?.[1]).not.toContain("newest 500");
  });

  test("session paging follows the cursor, stops at 500 and notes the cap", async () => {
    let id = 10_000;
    const auditToolCalls = vi.fn(async (..._a: unknown[]) => {
      const calls = Array.from({ length: 100 }, () => {
        const n = id--;
        return call(n, { a: 1 }, { calledAt: NOW - (10_001 - n) * 1000 });
      });
      const last = calls[calls.length - 1];
      return {
        toolCalls: calls,
        hasMore: true,
        nextCursor: last ? { calledAt: last.calledAt, id: last.id } : null,
      };
    });
    const h = harness({ client: { auditToolCalls } });
    await h.commands["nimbus.showToolCalls"](row());
    expect(auditToolCalls).toHaveBeenCalledTimes(5);
    expect(auditToolCalls.mock.calls[1]?.[0]).toEqual({
      sessionId: "s1",
      limit: 100,
      cursor: { calledAt: NOW - 100_000, id: 9901 },
    });
    expect(h.openMarkdown.mock.calls[0]?.[1]).toContain(
      "Showing the first 500 calls the Gateway returned; it holds more.",
    );
  });

  // The client does not document the page order, so paging follows any
  // cursor it has not seen before, in either direction.
  test.each([
    ["descending", (n: number) => ({ calledAt: NOW - n * 1000, id: 100 - n })],
    ["ascending", (n: number) => ({ calledAt: NOW + n * 1000, id: 100 + n })],
  ])("tool-call paging follows %s cursors to the last page", async (_dir, cursorAt) => {
    let page = 0;
    const auditToolCalls = vi.fn(async (..._a: unknown[]) => {
      page += 1;
      return {
        toolCalls: [call(page, { a: 1 })],
        hasMore: page < 3,
        nextCursor: page < 3 ? cursorAt(page) : null,
      };
    });
    const h = harness({ client: { auditToolCalls } });
    await h.commands["nimbus.showToolCalls"](row());
    expect(auditToolCalls).toHaveBeenCalledTimes(3);
    expect(auditToolCalls.mock.calls[2]?.[0]).toEqual({
      sessionId: "s1",
      limit: 100,
      cursor: cursorAt(2),
    });
    const md = h.openMarkdown.mock.calls[0]?.[1];
    expect(md).toContain("tool-1");
    expect(md).toContain("tool-3");
    expect(md).not.toContain("paging stopped early");
  });

  test("a tool-call cursor seen before stops the loop and says so", async () => {
    const cursors = [
      { calledAt: NOW - 3000, id: 3 },
      { calledAt: NOW - 4000, id: 4 },
      { calledAt: NOW - 3000, id: 3 },
    ];
    let page = 0;
    const auditToolCalls = vi.fn(async (..._a: unknown[]) => {
      const nextCursor = cursors[page] ?? null;
      page += 1;
      return { toolCalls: [call(page, { a: 1 })], hasMore: true, nextCursor };
    });
    const h = harness({ client: { auditToolCalls } });
    await h.commands["nimbus.showToolCalls"](row());
    expect(auditToolCalls).toHaveBeenCalledTimes(3);
    const md = h.openMarkdown.mock.calls[0]?.[1];
    expect(md).not.toContain("first 500");
    expect(md).toContain("The Gateway's paging stopped early; older calls were not checked.");
  });

  test("a null tool-call cursor with hasMore stops the loop and says so", async () => {
    const auditToolCalls = vi.fn(async (..._a: unknown[]) => ({
      toolCalls: [call(3, { a: 1 })],
      hasMore: true,
      nextCursor: null,
    }));
    const h = harness({ client: { auditToolCalls } });
    await h.commands["nimbus.showToolCalls"](row());
    expect(auditToolCalls).toHaveBeenCalledTimes(1);
    expect(h.openMarkdown.mock.calls[0]?.[1]).toContain("paging stopped early");
  });

  test("an empty tool-call page with hasMore stops the loop and says so", async () => {
    let page = 0;
    const auditToolCalls = vi.fn(async (..._a: unknown[]) => {
      page += 1;
      return {
        toolCalls: page === 1 ? [call(1, { a: 1 })] : [],
        hasMore: true,
        nextCursor: { calledAt: NOW - page * 1000, id: 10 - page },
      };
    });
    const h = harness({ client: { auditToolCalls } });
    await h.commands["nimbus.showToolCalls"](row());
    expect(auditToolCalls).toHaveBeenCalledTimes(2);
    expect(h.openMarkdown.mock.calls[0]?.[1]).toContain("paging stopped early");
  });

  test("an early stop with no file match qualifies the message", async () => {
    const auditToolCalls = vi.fn(async (..._a: unknown[]) => ({
      toolCalls: [call(4, { path: "src/b.ts" })],
      hasMore: true,
      nextCursor: null,
    }));
    const h = harness({
      pick: byLabel("Calls mentioning this file"),
      activeFile: FILE,
      client: { auditToolCalls },
    });
    await h.commands["nimbus.showToolCalls"]();
    expect(h.window.showInformationMessage).toHaveBeenCalledWith(
      "Nimbus: no calls in the last 7 days mention this file (the Gateway's paging stopped early).",
      {},
    );
  });

  test("cancel during tool-call paging opens nothing", async () => {
    let h: ReturnType<typeof harness> | undefined;
    const auditToolCalls = vi.fn(async (..._a: unknown[]) => {
      h?.cancel();
      return {
        toolCalls: [call(3, { a: 1 })],
        hasMore: true,
        nextCursor: { calledAt: NOW - 3000, id: 3 },
      };
    });
    h = harness({ client: { auditToolCalls } });
    await h.commands["nimbus.showToolCalls"](row());
    expect(auditToolCalls).toHaveBeenCalledTimes(1);
    expect(h.openMarkdown).not.toHaveBeenCalled();
  });

  test("the file scope keeps only matches and counts unmatchable calls", async () => {
    const auditToolCalls = vi.fn(async (..._a: unknown[]) => ({
      toolCalls: [
        call(1, { path: "src/a.ts" }, { toolId: "matched-tool" }),
        call(2, null, { toolId: "null-tool" }),
        call(3, { truncated: true }, { toolId: "sentinel-tool" }),
        call(4, { path: "src/b.ts" }, { toolId: "other-tool" }),
      ],
      hasMore: false,
      nextCursor: null,
    }));
    const h = harness({
      pick: byLabel("Calls mentioning this file"),
      activeFile: FILE,
      client: { auditToolCalls },
    });
    await h.commands["nimbus.showToolCalls"]();
    expect(auditToolCalls).toHaveBeenCalledWith({ since: NOW - 7 * DAY, limit: 1000 });
    const [title, content] = h.openMarkdown.mock.calls[0] ?? [];
    expect(title).toBe("Tool calls — a.ts.md");
    expect(content).toContain("matched-tool");
    expect(content).not.toContain("null-tool");
    expect(content).not.toContain("sentinel-tool");
    expect(content).not.toContain("other-tool");
    expect(content).toContain("2 calls had no recorded parameters and could not be matched.");
  });

  test("the file scope with no match shows noMatchMessage", async () => {
    const auditToolCalls = vi.fn(async (..._a: unknown[]) => ({
      toolCalls: [call(2, null), call(4, { path: "src/b.ts" })],
      hasMore: false,
      nextCursor: null,
    }));
    const h = harness({
      pick: byLabel("Calls mentioning this file"),
      activeFile: FILE,
      client: { auditToolCalls },
    });
    await h.commands["nimbus.showToolCalls"]();
    expect(h.openMarkdown).not.toHaveBeenCalled();
    expect(h.window.showInformationMessage).toHaveBeenCalledWith(
      "Nimbus: no calls in the last 7 days mention this file (1 had no recorded parameters).",
      {},
    );
  });

  test("the file scan keeps the same since across pages", async () => {
    let id = 5000;
    const auditToolCalls = vi.fn(async (..._a: unknown[]) => {
      const calls = Array.from({ length: 1000 }, () => {
        const n = id--;
        return call(n, { p: "x" }, { calledAt: NOW - (5001 - n) * 1000 });
      });
      const last = calls[calls.length - 1];
      return {
        toolCalls: calls,
        hasMore: true,
        nextCursor: last ? { calledAt: last.calledAt, id: last.id } : null,
      };
    });
    const h = harness({
      pick: byLabel("Calls mentioning this file"),
      activeFile: FILE,
      client: { auditToolCalls },
    });
    await h.commands["nimbus.showToolCalls"]();
    expect(auditToolCalls).toHaveBeenCalledTimes(2);
    const sinces = auditToolCalls.mock.calls.map((c) => (c[0] as { since: number }).since);
    expect(sinces).toEqual([NOW - 7 * DAY, NOW - 7 * DAY]);
    expect(h.window.showInformationMessage).toHaveBeenCalledWith(
      "Nimbus: no calls in the last 7 days mention this file (the scan stopped at 2,000 calls).",
      {},
    );
  });

  test("no calls in a session shows the session's message", async () => {
    const auditToolCalls = vi.fn(async (..._a: unknown[]) => ({
      toolCalls: [],
      hasMore: false,
      nextCursor: null,
    }));
    const h = harness({ client: { auditToolCalls } });
    await h.commands["nimbus.showToolCalls"](row());
    expect(h.window.showInformationMessage).toHaveBeenCalledWith(
      "Nimbus: no tool calls recorded for this session.",
      {},
    );
  });
});
