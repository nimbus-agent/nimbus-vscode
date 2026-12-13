import { type ConsentDecision, JsonRpcError, type ToolCallLogEntry } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";

import { createAuditCommands } from "../../src/audit/commands.js";
import { describeAuditError } from "../../src/audit/errors.js";
import { pickSession } from "../../src/sessions/pick.js";
import type { SessionSummary } from "../../src/sidebar/sessions.js";

const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);
const DAY = 86_400_000;
const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";

function decision(id: number): ConsentDecision {
  return {
    auditId: id,
    actionType: "fs.write",
    decision: "approved",
    answerSource: "human",
    timestamp: NOW - id * 1000,
  };
}

function call(id: number, params: unknown, over: Partial<ToolCallLogEntry> = {}): ToolCallLogEntry {
  return {
    id,
    sessionId: "s1",
    toolId: `tool-${id}`,
    service: "fs",
    calledAt: NOW - id * 1000,
    durationMs: 5,
    resultEnvelope: "ok",
    status: "ok",
    params,
    ...over,
  };
}

function session(over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: "s1",
    lastWriteAt: NOW - 60_000,
    chunkCount: 2,
    title: null,
    pinned: false,
    pinnedAt: null,
    ...over,
  };
}

interface HarnessOpts {
  connected?: boolean;
  client?: Record<string, unknown>;
  pick?: (items: readonly { label: string }[], opts: unknown) => unknown;
  current?: string;
  activeFile?: { relative: string; absolute: string; basename: string };
  sessions?: SessionSummary[];
}

function harness(over: HarnessOpts = {}) {
  const logged: string[] = [];
  let cancel: (() => void) | undefined;
  const client = {
    auditConsentHistory: vi.fn(async (..._a: unknown[]) => ({
      decisions: [decision(1)],
      hasMore: false,
      nextCursor: null,
    })),
    auditToolCalls: vi.fn(async (..._a: unknown[]) => ({
      toolCalls: [call(1, { path: "x" })],
      hasMore: false,
      nextCursor: null,
    })),
    auditVerify: vi.fn(async (..._a: unknown[]) => ({
      ok: true,
      verifiedRows: 42,
      lastVerifiedId: 42,
    })),
    ...over.client,
  };
  const window = {
    showInformationMessage: vi.fn(async (..._a: unknown[]) => undefined),
    showErrorMessage: vi.fn(async (..._a: unknown[]) => undefined),
    showQuickPick: vi.fn(async (items: readonly { label: string }[], opts?: unknown) =>
      over.pick ? over.pick(items, opts) : items[0],
    ),
    withProgress: vi.fn(
      async (
        _o: unknown,
        task: (p: unknown, t: { onCancellationRequested(cb: () => void): unknown }) => unknown,
      ) =>
        task(
          { report: () => {} },
          {
            onCancellationRequested: (cb: () => void) => {
              cancel = cb;
              return { dispose: () => {} };
            },
          },
        ),
    ),
  };
  const openMarkdown = vi.fn(async (_t: string, _c: string) => {});
  const noteTransportFailure = vi.fn();
  const listSessions = vi.fn(async () => over.sessions ?? [session()]);
  const commands = createAuditCommands({
    window: window as never,
    client: () => (over.connected === false ? undefined : (client as never)),
    currentSessionId: () => over.current,
    activeFile: () => over.activeFile,
    listSessions,
    openMarkdown,
    noteTransportFailure,
    log: {
      warn: (m: string) => logged.push(`warn:${m}`),
      debug: (m: string) => logged.push(`debug:${m}`),
    },
    now: () => NOW,
    caseInsensitivePaths: false,
  });
  return {
    commands,
    client,
    window,
    openMarkdown,
    noteTransportFailure,
    listSessions,
    logged,
    cancel: () => cancel?.(),
  };
}

const byLabel =
  (...labels: string[]) =>
  (items: readonly { label: string }[]) => {
    for (const l of labels) {
      const hit = items.find((i) => i.label === l);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };

describe("not connected", () => {
  test.each([
    "nimbus.showApprovalHistory",
    "nimbus.showToolCalls",
    "nimbus.verifyAuditChain",
  ] as const)("%s shows the error before any prompt", async (id) => {
    const h = harness({ connected: false });
    await h.commands[id]();
    expect(h.window.showErrorMessage).toHaveBeenCalledWith(NOT_CONNECTED);
    expect(h.window.showQuickPick).not.toHaveBeenCalled();
    expect(h.window.withProgress).not.toHaveBeenCalled();
  });
});

describe("approval history", () => {
  test("pages until hasMore is false and opens one document", async () => {
    const pages = [
      { decisions: [decision(30)], hasMore: true, nextCursor: { id: 30 } },
      { decisions: [decision(20)], hasMore: true, nextCursor: { id: 20 } },
      { decisions: [decision(10)], hasMore: false, nextCursor: null },
    ];
    const auditConsentHistory = vi.fn(async (..._a: unknown[]) => pages.shift());
    const h = harness({ client: { auditConsentHistory } });
    await h.commands["nimbus.showApprovalHistory"]();
    expect(auditConsentHistory).toHaveBeenCalledTimes(3);
    expect(auditConsentHistory.mock.calls[0]?.[0]).toEqual({ limit: 100, sinceMs: NOW - DAY });
    expect(auditConsentHistory.mock.calls[1]?.[0]).toEqual({
      limit: 100,
      sinceMs: NOW - DAY,
      cursor: { id: 30 },
    });
    expect(h.openMarkdown).toHaveBeenCalledTimes(1);
    const [title, content] = h.openMarkdown.mock.calls[0] ?? [];
    expect(title).toBe("Approval history.md");
    expect(content).toContain("Last 24 hours · All decisions");
    expect(h.window.withProgress.mock.calls[0]?.[0]).toEqual({
      location: 15,
      title: "Reading approval history…",
      cancellable: true,
    });
  });

  test("passes the picked decision filter and the all-time window", async () => {
    const auditConsentHistory = vi.fn(async (..._a: unknown[]) => ({
      decisions: [decision(1)],
      hasMore: false,
      nextCursor: null,
    }));
    const h = harness({
      client: { auditConsentHistory },
      pick: byLabel("All time", "Rejected"),
    });
    await h.commands["nimbus.showApprovalHistory"]();
    expect(auditConsentHistory.mock.calls[0]?.[0]).toEqual({ limit: 100, decision: "rejected" });
  });

  test("a cursor that repeats ends the loop after the second page", async () => {
    const auditConsentHistory = vi.fn(async (..._a: unknown[]) => ({
      decisions: [decision(5)],
      hasMore: true,
      nextCursor: { id: 5 },
    }));
    const h = harness({ client: { auditConsentHistory } });
    await h.commands["nimbus.showApprovalHistory"]();
    expect(auditConsentHistory).toHaveBeenCalledTimes(2);
    expect(h.openMarkdown).toHaveBeenCalledTimes(1);
    // Stopped by the repeat, not the cap: no "Gateway holds more" note, but
    // the early stop is said.
    expect(h.openMarkdown.mock.calls[0]?.[1]).not.toContain("the Gateway holds more");
    expect(h.openMarkdown.mock.calls[0]?.[1]).toContain(
      "The Gateway's paging stopped early; older decisions were not checked.",
    );
  });

  test("a last page with hasMore false is not an early stop", async () => {
    const h = harness();
    await h.commands["nimbus.showApprovalHistory"]();
    expect(h.openMarkdown.mock.calls[0]?.[1]).not.toContain("paging stopped early");
  });

  test("the 1,000 cap with more on the Gateway says so", async () => {
    let next = 100_000;
    const auditConsentHistory = vi.fn(async (..._a: unknown[]) => {
      const ds = Array.from({ length: 100 }, (_, i) => decision(next - i));
      next -= 100;
      return { decisions: ds, hasMore: true, nextCursor: { id: next } };
    });
    const h = harness({ client: { auditConsentHistory } });
    await h.commands["nimbus.showApprovalHistory"]();
    expect(auditConsentHistory).toHaveBeenCalledTimes(10);
    expect(h.openMarkdown.mock.calls[0]?.[1]).toContain(
      "Showing the newest 1,000 decisions; the Gateway holds more.",
    );
  });

  test("cancel during paging opens nothing", async () => {
    let h: ReturnType<typeof harness> | undefined;
    const auditConsentHistory = vi.fn(async (..._a: unknown[]) => {
      h?.cancel();
      return { decisions: [decision(9)], hasMore: true, nextCursor: { id: 9 } };
    });
    h = harness({ client: { auditConsentHistory } });
    await h.commands["nimbus.showApprovalHistory"]();
    expect(auditConsentHistory).toHaveBeenCalledTimes(1);
    expect(h.openMarkdown).not.toHaveBeenCalled();
    expect(h.window.showInformationMessage).not.toHaveBeenCalled();
  });

  test("zero decisions shows the info message and no document", async () => {
    const auditConsentHistory = vi.fn(async (..._a: unknown[]) => ({
      decisions: [],
      hasMore: false,
      nextCursor: null,
    }));
    const h = harness({ client: { auditConsentHistory } });
    await h.commands["nimbus.showApprovalHistory"]();
    expect(h.window.showInformationMessage).toHaveBeenCalledWith(
      "Nimbus: no approval decisions in that window.",
      {},
    );
    expect(h.openMarkdown).not.toHaveBeenCalled();
  });

  test("Esc at either pick stops", async () => {
    const first = harness({ pick: () => undefined });
    await first.commands["nimbus.showApprovalHistory"]();
    expect(first.window.showQuickPick).toHaveBeenCalledTimes(1);
    expect(first.client.auditConsentHistory).not.toHaveBeenCalled();

    let n = 0;
    const second = harness({ pick: (items) => (n++ === 0 ? items[0] : undefined) });
    await second.commands["nimbus.showApprovalHistory"]();
    expect(second.window.showQuickPick).toHaveBeenCalledTimes(2);
    expect(second.client.auditConsentHistory).not.toHaveBeenCalled();
  });
});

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

describe("verify", () => {
  test("calls auditVerify with full: true under a non-cancellable progress", async () => {
    const h = harness();
    await h.commands["nimbus.verifyAuditChain"]();
    expect(h.client.auditVerify).toHaveBeenCalledWith({ full: true });
    expect(h.window.withProgress.mock.calls[0]?.[0]).toEqual({
      location: 15,
      title: "Verifying the audit chain…",
    });
    expect(h.window.showInformationMessage).toHaveBeenCalledWith(
      "Audit chain intact — 42 rows verified.",
      {},
    );
  });

  test.each([
    [1, "Audit chain intact — 1 row verified."],
    [12_345, "Audit chain intact — 12,345 rows verified."],
  ])("%d verified rows read as a counted noun", async (verifiedRows, text) => {
    const h = harness({
      client: {
        auditVerify: vi.fn(async () => ({ ok: true, verifiedRows, lastVerifiedId: verifiedRows })),
      },
    });
    await h.commands["nimbus.verifyAuditChain"]();
    expect(h.window.showInformationMessage).toHaveBeenCalledWith(text, {});
  });

  test("a broken chain with a reason", async () => {
    const h = harness({
      client: {
        auditVerify: vi.fn(async () => ({
          ok: false,
          verifiedRows: 6,
          lastVerifiedId: 6,
          firstBreakAtId: 7,
          reason: "hash mismatch",
        })),
      },
    });
    await h.commands["nimbus.verifyAuditChain"]();
    expect(h.window.showErrorMessage).toHaveBeenCalledWith(
      "Audit chain broke at row 7: hash mismatch.",
    );
  });

  test("a broken chain without an id or reason", async () => {
    const h = harness({
      client: {
        auditVerify: vi.fn(async () => ({ ok: false, verifiedRows: 0, lastVerifiedId: 0 })),
      },
    });
    await h.commands["nimbus.verifyAuditChain"]();
    expect(h.window.showErrorMessage).toHaveBeenCalledWith("Audit chain broke at row ?.");
  });
});

describe("errors", () => {
  test("a -32601 reads as an old Gateway and is not a transport failure", async () => {
    const h = harness({
      client: {
        auditConsentHistory: vi.fn(async () => {
          throw new JsonRpcError("nope", -32601, undefined);
        }),
      },
    });
    await h.commands["nimbus.showApprovalHistory"]();
    expect(h.window.showErrorMessage).toHaveBeenCalledWith(
      "Nimbus: this Gateway can't show approval history — update Nimbus.",
    );
    expect(h.noteTransportFailure).not.toHaveBeenCalled();
    expect(h.logged.filter((l) => l.startsWith("warn:"))).toHaveLength(1);
  });

  test("a plain error is a transport failure and logs at warn", async () => {
    const err = new Error("pipe");
    const h = harness({
      client: {
        auditVerify: vi.fn(async () => {
          throw err;
        }),
      },
    });
    await h.commands["nimbus.verifyAuditChain"]();
    expect(h.window.showErrorMessage).toHaveBeenCalledWith(
      "Nimbus: couldn't verify the audit chain: pipe.",
    );
    expect(h.noteTransportFailure).toHaveBeenCalledTimes(1);
    expect(h.noteTransportFailure).toHaveBeenCalledWith(err);
    expect(h.logged).toContain("warn:Nimbus: couldn't verify the audit chain: pipe.");
  });

  test("a failing session list is reported under show tool calls", async () => {
    const h = harness({ pick: byLabel("A session…") });
    h.listSessions.mockRejectedValueOnce(new Error("gone"));
    await h.commands["nimbus.showToolCalls"]();
    expect(h.window.showErrorMessage).toHaveBeenCalledWith(
      "Nimbus: couldn't show tool calls: gone.",
    );
  });

  test("describeAuditError is pure", () => {
    expect(describeAuditError(new JsonRpcError("x", -32601, undefined), "show tool calls")).toEqual(
      {
        text: "Nimbus: this Gateway can't show tool calls — update Nimbus.",
        transport: false,
      },
    );
    expect(
      describeAuditError(new JsonRpcError("refused", -32000, undefined), "show tool calls"),
    ).toEqual({
      text: "Nimbus: couldn't show tool calls: refused.",
      transport: false,
    });
    expect(describeAuditError(new Error("pipe"), "verify the audit chain")).toEqual({
      text: "Nimbus: couldn't verify the audit chain: pipe.",
      transport: true,
    });
  });
});

describe("pickSession", () => {
  test("offers sessions sorted pinned first and returns the pick", async () => {
    const showQuickPick = vi.fn(
      async (items: readonly { label: string }[], _o?: unknown) => items[0],
    );
    const sessions = [
      session({ sessionId: "s1", title: "Alpha" }),
      session({ sessionId: "s2", title: "Pinned", pinned: true, pinnedAt: NOW - 5 }),
    ];
    const picked = await pickSession({ showQuickPick } as never, sessions, NOW);
    expect(showQuickPick.mock.calls[0]?.[0].map((i) => i.label)).toEqual(["Pinned", "Alpha"]);
    expect(showQuickPick.mock.calls[0]?.[1]).toEqual({
      placeHolder: "Pick a session",
      matchOnDescription: true,
    });
    expect(picked?.sessionId).toBe("s2");
  });

  test("Esc returns undefined", async () => {
    const showQuickPick = vi.fn(async () => undefined);
    expect(await pickSession({ showQuickPick } as never, [session()], NOW)).toBeUndefined();
  });
});
