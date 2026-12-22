import { JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import { renderTranscriptMarkdown } from "../../src/sessions/text.js";
import {
  harness,
  ID_A,
  ID_B,
  infos,
  NOW,
  row,
  SESSIONS,
  summary,
} from "./helpers/sessions-commands-harness.js";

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
