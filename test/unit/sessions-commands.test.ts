import { JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";

import { createSessionCommands } from "../../src/sessions/commands.js";
import { renderTranscriptMarkdown } from "../../src/sessions/text.js";
import type { SessionSummary } from "../../src/sidebar/sessions.js";

const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);
const ID_A = "aaaaaaaa-1111-2222-3333-444444444444";
const ID_B = "bbbbbbbb-1111-2222-3333-444444444444";

function summary(over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: ID_A,
    lastWriteAt: NOW - 60_000,
    chunkCount: 4,
    title: null,
    pinned: false,
    pinnedAt: null,
    ...over,
  };
}

function row(s: SessionSummary = summary()) {
  return { label: "x", contextValue: "nimbusSession", payload: s };
}

const SESSIONS: SessionSummary[] = [
  summary({ sessionId: ID_A, title: "Alpha" }),
  summary({ sessionId: ID_B, pinned: true, pinnedAt: NOW - 1000 }),
];

interface HarnessOpts {
  client?: Record<string, unknown> | "none";
  window?: Record<string, unknown>;
  current?: string;
  replying?: boolean;
}

function harness(over: HarnessOpts = {}) {
  const order: string[] = [];
  const logged: string[] = [];
  const client = {
    sessionList: vi.fn(async () => ({ sessions: SESSIONS })),
    sessionSetTitle: vi.fn(async (..._a: unknown[]) => ({ ok: true })),
    sessionSetPinned: vi.fn(async (..._a: unknown[]) => ({ ok: true })),
    sessionRecall: vi.fn(async (..._a: unknown[]) => ({
      chunks: [{ chunkText: "hello there", role: "user", createdAt: NOW - 5000, distance: 0.1 }],
    })),
    getSessionTranscript: vi.fn(async (..._a: unknown[]) => ({
      sessionId: ID_A,
      turns: [{ role: "user", text: "hi", timestamp: NOW - 10_000 }],
      hasMore: false,
    })),
    sessionClear: vi.fn(async (..._a: unknown[]) => {
      order.push("sessionClear");
      return { ok: true, cleared: ID_A };
    }),
    ...(over.client === "none" ? {} : over.client),
  };
  const window = {
    showInformationMessage: vi.fn(async (..._a: unknown[]) => undefined),
    showWarningMessage: vi.fn(async (..._a: unknown[]) => "Clear"),
    showErrorMessage: vi.fn(async (..._a: unknown[]) => undefined),
    showInputBox: vi.fn(async (..._a: unknown[]): Promise<string | undefined> => "New name"),
    showQuickPick: vi.fn(async (items: readonly unknown[], ..._a: unknown[]) => items[0]),
    ...over.window,
  };
  const refresh = vi.fn();
  const resetConversation = vi.fn(async () => {
    order.push("reset");
  });
  const openSession = vi.fn(async (_id: string) => {});
  const openMarkdown = vi.fn(async (_name: string, _content: string) => {});
  const noteTransportFailure = vi.fn();
  const log = {
    info: (m: string) => logged.push(`info:${m}`),
    warn: (m: string) => logged.push(`warn:${m}`),
    error: (m: string) => logged.push(`error:${m}`),
    debug: (m: string) => logged.push(`debug:${m}`),
  };
  const commands = createSessionCommands({
    window: window as never,
    client: () => (over.client === "none" ? undefined : (client as never)),
    currentSessionId: () => over.current,
    isReplying: () => over.replying ?? false,
    resetConversation,
    openSession,
    openMarkdown,
    refresh,
    noteTransportFailure,
    log,
    now: () => NOW,
  });
  const run = async (id: string, node?: unknown): Promise<void> => {
    const fn = commands[id];
    if (fn === undefined) throw new Error(`no command ${id}`);
    await fn(node);
  };
  return {
    commands,
    run,
    client,
    window,
    refresh,
    resetConversation,
    openSession,
    openMarkdown,
    noteTransportFailure,
    logged,
    order,
  };
}

const infos = (h: ReturnType<typeof harness>) =>
  h.window.showInformationMessage.mock.calls.map((c) => c[0]);

test("registers exactly the seven command ids", () => {
  expect(Object.keys(harness().commands).sort()).toEqual(
    [
      "nimbus.clearAllSessions",
      "nimbus.clearSession",
      "nimbus.exportSession",
      "nimbus.pinSession",
      "nimbus.renameSession",
      "nimbus.searchInSession",
      "nimbus.unpinSession",
    ].sort(),
  );
});

describe("target resolution", () => {
  test("not connected → error before any prompt", async () => {
    for (const id of Object.keys(harness().commands)) {
      const h = harness({ client: "none" });
      await h.run(id);
      expect(h.window.showErrorMessage).toHaveBeenCalledWith("Nimbus: not connected to Gateway.");
      expect(h.window.showQuickPick).not.toHaveBeenCalled();
      expect(h.window.showInputBox).not.toHaveBeenCalled();
      expect(h.window.showWarningMessage).not.toHaveBeenCalled();
    }
  });

  test("with a row, no Quick Pick is shown", async () => {
    const h = harness();
    await h.run("nimbus.pinSession", row());
    expect(h.window.showQuickPick).not.toHaveBeenCalled();
    expect(h.client.sessionList).not.toHaveBeenCalled();
    expect(h.client.sessionSetPinned).toHaveBeenCalledWith({ sessionId: ID_A, pinned: true });
  });

  test("palette: Quick Pick over sorted sessions with row label/description", async () => {
    const h = harness();
    await h.run("nimbus.exportSession");
    const items = h.window.showQuickPick.mock.calls[0]?.[0] as {
      label: string;
      description: string;
    }[];
    expect(items.map((i) => i.label)).toEqual(["Session bbbbbbbb", "Alpha"]);
    expect(items[0]?.description.startsWith("pinned · ")).toBe(true);
    expect(h.client.getSessionTranscript).toHaveBeenCalledWith({ sessionId: ID_B, limit: 500 });
  });

  test("Esc on the Quick Pick stops", async () => {
    const h = harness({ window: { showQuickPick: vi.fn(async () => undefined) } });
    await h.run("nimbus.clearSession");
    expect(h.window.showWarningMessage).not.toHaveBeenCalled();
    expect(h.client.sessionClear).not.toHaveBeenCalled();
  });

  test("zero sessions → info, no Quick Pick", async () => {
    const h = harness({ client: { sessionList: vi.fn(async () => ({ sessions: [] })) } });
    await h.run("nimbus.renameSession");
    expect(infos(h)).toEqual(["Nimbus: no sessions yet."]);
    expect(h.window.showQuickPick).not.toHaveBeenCalled();
  });

  test("pin offers only unpinned sessions", async () => {
    const h = harness();
    await h.run("nimbus.pinSession");
    const items = h.window.showQuickPick.mock.calls[0]?.[0] as { label: string }[];
    expect(items.map((i) => i.label)).toEqual(["Alpha"]);
  });

  test("unpin offers only pinned sessions", async () => {
    const h = harness();
    await h.run("nimbus.unpinSession");
    const items = h.window.showQuickPick.mock.calls[0]?.[0] as { label: string }[];
    expect(items.map((i) => i.label)).toEqual(["Session bbbbbbbb"]);
    expect(h.client.sessionSetPinned).toHaveBeenCalledWith({ sessionId: ID_B, pinned: false });
  });

  test("no unpinned / no pinned sessions → info", async () => {
    const allPinned = harness({
      client: { sessionList: vi.fn(async () => ({ sessions: [SESSIONS[1]] })) },
    });
    await allPinned.run("nimbus.pinSession");
    expect(infos(allPinned)).toEqual(["Nimbus: no unpinned sessions."]);
    const nonePinned = harness({
      client: { sessionList: vi.fn(async () => ({ sessions: [SESSIONS[0]] })) },
    });
    await nonePinned.run("nimbus.unpinSession");
    expect(infos(nonePinned)).toEqual(["Nimbus: no pinned sessions."]);
  });

  test("a failing sessionList maps with the command's own action", async () => {
    const h = harness({
      client: {
        sessionList: vi.fn(async () => {
          throw new Error("socket closed");
        }),
      },
    });
    await h.run("nimbus.exportSession");
    expect(h.window.showWarningMessage).toHaveBeenCalledWith(
      "Nimbus: couldn't export the session: socket closed",
    );
    expect(h.noteTransportFailure).toHaveBeenCalled();
  });
});

test("double invoke on the same session → one RPC", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const h = harness({
    client: {
      sessionSetPinned: vi.fn(async () => {
        await gate;
        return { ok: true };
      }),
    },
  });
  const first = h.run("nimbus.pinSession", row());
  await h.run("nimbus.pinSession", row());
  release();
  await first;
  expect(h.client.sessionSetPinned).toHaveBeenCalledTimes(1);
});

describe("rename", () => {
  test("passes prompt, value and validateInput; sends trimmed title; refreshes", async () => {
    const h = harness({ window: { showInputBox: vi.fn(async () => "  New name  ") } });
    await h.run("nimbus.renameSession", row(summary({ title: "Old" })));
    const opts = h.window.showInputBox.mock.calls[0]?.[0] as {
      prompt: string;
      value: string;
      validateInput: (v: string) => string | undefined;
    };
    expect(opts.prompt).toBe("Name this session (leave empty to clear the name)");
    expect(opts.value).toBe("Old");
    expect(opts.validateInput("x".repeat(201))).toBeDefined();
    expect(opts.validateInput("")).toBeUndefined();
    expect(h.client.sessionSetTitle).toHaveBeenCalledWith({ sessionId: ID_A, title: "New name" });
    expect(h.refresh).toHaveBeenCalled();
  });

  test("value defaults to empty when untitled", async () => {
    const h = harness();
    await h.run("nimbus.renameSession", row());
    expect(h.window.showInputBox.mock.calls[0]?.[0]).toMatchObject({ value: "" });
  });

  test("unchanged → no call", async () => {
    const h = harness({ window: { showInputBox: vi.fn(async () => " Old ") } });
    await h.run("nimbus.renameSession", row(summary({ title: "Old" })));
    expect(h.client.sessionSetTitle).not.toHaveBeenCalled();
    const h2 = harness({ window: { showInputBox: vi.fn(async () => "") } });
    await h2.run("nimbus.renameSession", row());
    expect(h2.client.sessionSetTitle).not.toHaveBeenCalled();
  });

  test("empty clears → null", async () => {
    const h = harness({ window: { showInputBox: vi.fn(async () => "   ") } });
    await h.run("nimbus.renameSession", row(summary({ title: "Old" })));
    expect(h.client.sessionSetTitle).toHaveBeenCalledWith({ sessionId: ID_A, title: null });
  });

  test("Esc stops; an invalid returned value is re-validated and not sent", async () => {
    const esc = harness({ window: { showInputBox: vi.fn(async () => undefined) } });
    await esc.run("nimbus.renameSession", row());
    expect(esc.client.sessionSetTitle).not.toHaveBeenCalled();
    const bad = harness({ window: { showInputBox: vi.fn(async () => "a\u0007b") } });
    await bad.run("nimbus.renameSession", row());
    expect(bad.client.sessionSetTitle).not.toHaveBeenCalled();
  });

  test("refusal → info + refresh", async () => {
    const h = harness({
      client: {
        sessionSetTitle: vi.fn(async () => {
          throw new JsonRpcError("session not found", -32004, undefined);
        }),
      },
    });
    await h.run("nimbus.renameSession", row());
    expect(infos(h)).toEqual([
      "Nimbus: the Gateway refused to rename this session: session not found",
    ]);
    expect(h.refresh).toHaveBeenCalled();
    expect(h.noteTransportFailure).not.toHaveBeenCalled();
  });
});

describe("pin / unpin", () => {
  test("pin and unpin call sessionSetPinned and refresh", async () => {
    const h = harness();
    await h.run("nimbus.pinSession", row());
    expect(h.client.sessionSetPinned).toHaveBeenCalledWith({ sessionId: ID_A, pinned: true });
    expect(h.refresh).toHaveBeenCalledTimes(1);
    await h.run("nimbus.unpinSession", row(SESSIONS[1]));
    expect(h.client.sessionSetPinned).toHaveBeenCalledWith({ sessionId: ID_B, pinned: false });
    expect(h.refresh).toHaveBeenCalledTimes(2);
  });

  test("transport error → warning + noteTransportFailure + warn log, no refresh", async () => {
    const err = new Error("ECONNRESET");
    const h = harness({
      client: {
        sessionSetPinned: vi.fn(async () => {
          throw err;
        }),
      },
    });
    await h.run("nimbus.pinSession", row());
    expect(h.window.showWarningMessage).toHaveBeenCalledWith(
      "Nimbus: couldn't pin the session: ECONNRESET",
    );
    expect(h.noteTransportFailure).toHaveBeenCalledWith(err);
    expect(h.logged.some((l) => l.startsWith("warn:") && l.includes("ECONNRESET"))).toBe(true);
    expect(h.refresh).not.toHaveBeenCalled();
  });

  test("method not found → update-Nimbus info", async () => {
    const h = harness({
      client: {
        sessionSetPinned: vi.fn(async () => {
          throw new JsonRpcError("no method", -32601, undefined);
        }),
      },
    });
    await h.run("nimbus.unpinSession", row(SESSIONS[1]));
    expect(infos(h)).toEqual(["Nimbus: this Gateway can't unpin sessions — update Nimbus."]);
  });
});

describe("search", () => {
  test("empty query stops", async () => {
    const h = harness({ window: { showInputBox: vi.fn(async () => "   ") } });
    await h.run("nimbus.searchInSession", row());
    expect(h.client.sessionRecall).not.toHaveBeenCalled();
  });

  test("query → sessionRecall topK 8; accept → openSession", async () => {
    const h = harness({ window: { showInputBox: vi.fn(async () => " deploy ") } });
    await h.run("nimbus.searchInSession", row());
    expect(h.client.sessionRecall).toHaveBeenCalledWith({
      sessionId: ID_A,
      query: "deploy",
      topK: 8,
    });
    const items = h.window.showQuickPick.mock.calls[0]?.[0] as { label: string }[];
    expect(items[0]?.label).toBe("$(account) hello there");
    expect(h.openSession).toHaveBeenCalledWith(ID_A);
  });

  test("Esc on results → no open", async () => {
    const h = harness({
      window: { showInputBox: vi.fn(async () => "q"), showQuickPick: vi.fn(async () => undefined) },
    });
    await h.run("nimbus.searchInSession", row());
    expect(h.openSession).not.toHaveBeenCalled();
  });

  test("tool-only result → no matches info", async () => {
    const h = harness({
      window: { showInputBox: vi.fn(async () => "q") },
      client: {
        sessionRecall: vi.fn(async () => ({
          chunks: [{ chunkText: "raw tool output", role: "tool", createdAt: NOW, distance: 0 }],
        })),
      },
    });
    await h.run("nimbus.searchInSession", row());
    expect(infos(h)).toEqual(["Nimbus: no matches in this session."]);
    expect(h.window.showQuickPick).not.toHaveBeenCalled();
  });

  test("-32021 → warming info", async () => {
    const h = harness({
      window: { showInputBox: vi.fn(async () => "q") },
      client: {
        sessionRecall: vi.fn(async () => {
          throw new JsonRpcError("warming", -32021, undefined);
        }),
      },
    });
    await h.run("nimbus.searchInSession", row());
    expect(infos(h)).toEqual([
      "Nimbus: the Gateway's search is still warming up — try again in a moment.",
    ]);
  });
});

describe("export", () => {
  test("zero turns → info, nothing opened", async () => {
    const h = harness({
      client: {
        getSessionTranscript: vi.fn(async () => ({ sessionId: ID_A, turns: [], hasMore: false })),
      },
    });
    await h.run("nimbus.exportSession", row());
    expect(infos(h)).toEqual(["Nimbus: nothing to export — this session's transcript is empty."]);
    expect(h.openMarkdown).not.toHaveBeenCalled();
  });

  test("opens session-<short>.md with the rendered transcript", async () => {
    const h = harness();
    await h.run("nimbus.exportSession", row(summary({ title: "Alpha" })));
    const expected = renderTranscriptMarkdown(
      {
        title: "Alpha",
        sessionId: ID_A,
        turns: [{ role: "user", text: "hi", timestamp: NOW - 10_000 }],
        hasMore: false,
      },
      NOW,
    );
    expect(h.openMarkdown).toHaveBeenCalledWith("session-aaaaaaaa.md", expected);
    expect(h.refresh).not.toHaveBeenCalled();
  });
});

describe("clear", () => {
  test("modal text, { modal: true } and Clear button", async () => {
    const h = harness();
    await h.run("nimbus.clearSession", row(summary({ title: "Alpha" })));
    expect(h.window.showWarningMessage).toHaveBeenCalledWith(
      'Clear "Alpha"? Its messages are deleted from the Gateway.',
      { modal: true },
      "Clear",
    );
    const p = harness();
    await p.run("nimbus.clearSession", row(SESSIONS[1]));
    expect(p.window.showWarningMessage).toHaveBeenCalledWith(
      'Clear "Session bbbbbbbb"? Its messages are deleted from the Gateway. It is pinned.',
      { modal: true },
      "Clear",
    );
  });

  test("cancel → no call", async () => {
    const h = harness({ window: { showWarningMessage: vi.fn(async () => undefined) } });
    await h.run("nimbus.clearSession", row());
    expect(h.client.sessionClear).not.toHaveBeenCalled();
    expect(h.resetConversation).not.toHaveBeenCalled();
  });

  test("current session → reset before sessionClear; refresh", async () => {
    const h = harness({ current: ID_A });
    await h.run("nimbus.clearSession", row());
    expect(h.order).toEqual(["reset", "sessionClear"]);
    expect(h.client.sessionClear).toHaveBeenCalledWith({ sessionId: ID_A });
    expect(h.refresh).toHaveBeenCalled();
  });

  test("not current → no reset", async () => {
    const h = harness({ current: ID_B });
    await h.run("nimbus.clearSession", row());
    expect(h.resetConversation).not.toHaveBeenCalled();
    expect(h.client.sessionClear).toHaveBeenCalledWith({ sessionId: ID_A });
  });
});

describe("clear all", () => {
  test("modal text with pins; current unpinned → reset first; kept-pinned info; refresh", async () => {
    const h = harness({
      current: ID_A,
      client: {
        sessionClear: vi.fn(async () => {
          h.order.push("sessionClear");
          return { ok: true, cleared: "all", keptPinned: 1 };
        }),
      },
    });
    await h.run("nimbus.clearAllSessions");
    expect(h.window.showWarningMessage).toHaveBeenCalledWith(
      "Clear all unpinned sessions? 1 pinned session(s) will be kept.",
      { modal: true },
      "Clear",
    );
    expect(h.order).toEqual(["reset", "sessionClear"]);
    expect(h.client.sessionClear).toHaveBeenCalledWith({});
    expect(infos(h)).toEqual(["Nimbus: sessions cleared — kept 1 pinned"]);
    expect(h.refresh).toHaveBeenCalled();
  });

  test("modal text without pins; plain cleared info", async () => {
    const h = harness({
      client: {
        sessionList: vi.fn(async () => ({ sessions: [SESSIONS[0]] })),
        sessionClear: vi.fn(async () => ({ ok: true, cleared: "all", keptPinned: 0 })),
      },
    });
    await h.run("nimbus.clearAllSessions");
    expect(h.window.showWarningMessage).toHaveBeenCalledWith(
      "Clear all unpinned sessions?",
      { modal: true },
      "Clear",
    );
    expect(infos(h)).toEqual(["Nimbus: sessions cleared"]);
  });

  test("current pinned → no reset", async () => {
    const h = harness({ current: ID_B });
    await h.run("nimbus.clearAllSessions");
    expect(h.resetConversation).not.toHaveBeenCalled();
    expect(h.client.sessionClear).toHaveBeenCalledWith({});
  });

  test("current not listed → no reset", async () => {
    const h = harness({ current: "zzzz" });
    await h.run("nimbus.clearAllSessions");
    expect(h.resetConversation).not.toHaveBeenCalled();
  });

  test("cancel → no call", async () => {
    const h = harness({
      current: ID_A,
      window: { showWarningMessage: vi.fn(async () => undefined) },
    });
    await h.run("nimbus.clearAllSessions");
    expect(h.client.sessionClear).not.toHaveBeenCalled();
    expect(h.resetConversation).not.toHaveBeenCalled();
  });

  test("zero sessions / no unpinned → info, no modal", async () => {
    const zero = harness({ client: { sessionList: vi.fn(async () => ({ sessions: [] })) } });
    await zero.run("nimbus.clearAllSessions");
    expect(infos(zero)).toEqual(["Nimbus: no sessions yet."]);
    expect(zero.window.showWarningMessage).not.toHaveBeenCalled();
    const pinnedOnly = harness({
      client: { sessionList: vi.fn(async () => ({ sessions: [SESSIONS[1]] })) },
    });
    await pinnedOnly.run("nimbus.clearAllSessions");
    expect(infos(pinnedOnly)).toEqual(["Nimbus: no unpinned sessions."]);
    expect(pinnedOnly.window.showWarningMessage).not.toHaveBeenCalled();
  });

  test("failing list maps with 'clear'", async () => {
    const h = harness({
      client: {
        sessionList: vi.fn(async () => {
          throw new JsonRpcError("nope", -32601, undefined);
        }),
      },
    });
    await h.run("nimbus.clearAllSessions");
    expect(infos(h)).toEqual(["Nimbus: this Gateway can't clear sessions — update Nimbus."]);
  });

  test("double invoke → one clear", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const h = harness({
      client: {
        sessionClear: vi.fn(async () => {
          await gate;
          return { ok: true, cleared: "all" };
        }),
      },
    });
    const first = h.run("nimbus.clearAllSessions");
    await h.run("nimbus.clearAllSessions");
    release();
    await first;
    expect(h.client.sessionClear).toHaveBeenCalledTimes(1);
  });
});

describe("the per-session lock is released", () => {
  test("after Esc: a second invoke reaches the RPC", async () => {
    const answers: Array<string | undefined> = [undefined, "New name"];
    const h = harness({ window: { showInputBox: vi.fn(async () => answers.shift()) } });
    await h.run("nimbus.renameSession", row());
    expect(h.client.sessionSetTitle).not.toHaveBeenCalled();
    await h.run("nimbus.renameSession", row());
    expect(h.client.sessionSetTitle).toHaveBeenCalledWith({ sessionId: ID_A, title: "New name" });
  });

  test("after an error: a second invoke reaches the RPC", async () => {
    let calls = 0;
    const sessionSetPinned = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("ECONNRESET");
      return { ok: true };
    });
    const h = harness({ client: { sessionSetPinned } });
    await h.run("nimbus.pinSession", row());
    await h.run("nimbus.pinSession", row());
    expect(sessionSetPinned).toHaveBeenCalledTimes(2);
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });
});

describe("clear all: refusal", () => {
  test("a refused clear → info + refresh, and the guard is released", async () => {
    const sessionClear = vi.fn(async () => {
      throw new JsonRpcError("forbidden", -32003, undefined);
    });
    const h = harness({ client: { sessionClear } });
    await h.run("nimbus.clearAllSessions");
    expect(infos(h)).toEqual(["Nimbus: the Gateway refused to clear sessions: forbidden"]);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.noteTransportFailure).not.toHaveBeenCalled();
    await h.run("nimbus.clearAllSessions");
    expect(sessionClear).toHaveBeenCalledTimes(2);
  });
});

describe("clear during an unsaved first reply", () => {
  test("single clear: no current id but a reply in flight → reset first", async () => {
    const h = harness({ replying: true });
    await h.run("nimbus.clearSession", row());
    expect(h.order).toEqual(["reset", "sessionClear"]);
  });

  test("single clear: no current id, nothing replying → no reset", async () => {
    const h = harness({ replying: false });
    await h.run("nimbus.clearSession", row());
    expect(h.resetConversation).not.toHaveBeenCalled();
  });

  test("single clear: another session current, a reply in flight → no reset", async () => {
    const h = harness({ current: ID_B, replying: true });
    await h.run("nimbus.clearSession", row());
    expect(h.resetConversation).not.toHaveBeenCalled();
  });

  test("clear all: no current id but a reply in flight → reset first", async () => {
    const h = harness({ replying: true });
    await h.run("nimbus.clearAllSessions");
    expect(h.order).toEqual(["reset", "sessionClear"]);
  });

  test("clear all: current id not listed, a reply in flight → reset first", async () => {
    const h = harness({ current: "zzzz", replying: true });
    await h.run("nimbus.clearAllSessions");
    expect(h.order).toEqual(["reset", "sessionClear"]);
  });

  test("clear all: current pinned, a reply in flight → no reset", async () => {
    const h = harness({ current: ID_B, replying: true });
    await h.run("nimbus.clearAllSessions");
    expect(h.resetConversation).not.toHaveBeenCalled();
  });

  test("clear all: no current id, nothing replying → no reset", async () => {
    const h = harness();
    await h.run("nimbus.clearAllSessions");
    expect(h.resetConversation).not.toHaveBeenCalled();
  });
});

describe("clear all: its own wording", () => {
  test("a transport failure reads 'couldn't clear the sessions'", async () => {
    const h = harness({
      client: {
        sessionClear: vi.fn(async () => {
          throw new Error("socket closed");
        }),
      },
    });
    await h.run("nimbus.clearAllSessions");
    expect(h.window.showWarningMessage).toHaveBeenLastCalledWith(
      "Nimbus: couldn't clear the sessions: socket closed",
    );
  });

  test("a failing list reads 'couldn't clear the sessions'", async () => {
    const h = harness({
      client: {
        sessionList: vi.fn(async () => {
          throw new Error("socket closed");
        }),
      },
    });
    await h.run("nimbus.clearAllSessions");
    expect(h.window.showWarningMessage).toHaveBeenCalledWith(
      "Nimbus: couldn't clear the sessions: socket closed",
    );
  });
});

describe("an empty session id is never acted on", () => {
  test("picked from the palette, clear does nothing", async () => {
    const h = harness({
      client: {
        sessionList: vi.fn(async () => ({ sessions: [summary({ sessionId: "" })] })),
      },
    });
    await h.run("nimbus.clearSession");
    expect(h.window.showWarningMessage).not.toHaveBeenCalled();
    expect(h.client.sessionClear).not.toHaveBeenCalled();
  });
});

test("picker labels and descriptions cannot render an icon", async () => {
  const h = harness({
    client: {
      sessionList: vi.fn(async () => ({ sessions: [summary({ title: "$(alert) boom" })] })),
    },
  });
  await h.run("nimbus.exportSession");
  const items = h.window.showQuickPick.mock.calls[0]?.[0] as { label: string }[];
  expect(items[0]?.label).toBe("$\u200b(alert) boom");
});
