// Clear Session and Clear All Sessions.

import { JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import {
  harness,
  ID_A,
  ID_B,
  infos,
  row,
  SESSIONS,
  summary,
} from "./helpers/sessions-commands-harness.js";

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
