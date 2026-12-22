// What activation reads from settings, and what the chat does with no Gateway or an unusable message.

import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { env } from "vscode";
import { activateWithDeps } from "../../../src/extension.js";
import {
  type Captured,
  cmd,
  flush,
  makeFixture,
  TEST_SOCKET_PATH,
  teardown,
  waitForConnect,
} from "./activation-fixture.js";
import { lastAttachments } from "./attachment-messages.js";
import { doneAskStream } from "./fake-ask-stream.js";
import {
  type ClientLike,
  connectsOnce,
  disconnectedClient,
  makeFakeClient,
} from "./fake-gateway-client.js";
import { makeInlineHitlFixture } from "./inline-hitl-fixture.js";
import { NOT_CONNECTED_YET } from "./wiring-probes.js";

describe("activation reads its settings", () => {
  test("a short workspace root is named in the debug log as dropped from the leak check", async () => {
    // Narrowing the leak check silently would read as "we checked everything".
    const f = makeFixture({
      cfg: { logLevel: "debug" },
      workspaceFolders: [{ uri: { fsPath: "/w" } }],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const line = f.outputAppendLines.find((l) => l.includes("egress: leak check skipping"));
    expect(line).toMatch(/\[debug\] egress: leak check skipping \d+ short root\(s\): /);
    expect(line?.split("short root(s): ")[1]?.split(", ")).toContain("/w");
  });

  test("when every root is long enough to search for, nothing is reported as skipped", async () => {
    // os.tmpdir() is "/tmp" on Linux — always too short — so the temp dir is
    // pointed at a longer path for this activation: TMPDIR on POSIX, TEMP/TMP
    // on Windows. That is the situation a macOS or Windows user is in.
    const names = ["TMPDIR", "TEMP", "TMP"] as const;
    const saved = names.map((n) => [n, process.env[n]] as const);
    const longTemp = join(tmpdir(), "nimbus-long-enough-temp-root");
    for (const n of names) process.env[n] = longTemp;
    try {
      expect(tmpdir()).toBe(longTemp);
      const f = makeFixture({
        cfg: { logLevel: "debug" },
        workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      expect(
        f.outputAppendLines.some((l) => l.includes("Nimbus VS Code extension activating")),
      ).toBe(true);
      expect(f.outputAppendLines.some((l) => l.includes("leak check skipping"))).toBe(false);
    } finally {
      for (const [n, v] of saved) {
        if (v === undefined) delete process.env[n];
        else process.env[n] = v;
      }
    }
  });

  test("an explicit nimbus.socketPath is dialled as-is, without discovery", async () => {
    const override = join(tmpdir(), "nimbus-override.sock");
    const discover = vi.fn(async () => ({ socketPath: TEST_SOCKET_PATH, source: "default" }));
    const dialled: string[] = [];
    const f = makeFixture({ cfg: { socketPath: override }, discoverSocket: discover });
    const client = await makeFakeClient()();
    f.deps.openClient = async (socketPath) => {
      dialled.push(socketPath);
      return client;
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(dialled).toEqual([override]);
    expect(discover).not.toHaveBeenCalled();
  });

  test("the Connectors view lists never-configured services only when the setting asks", async () => {
    const connectorListStatus = vi.fn(async () => [
      {
        serviceId: "airflow",
        status: "ok" as const,
        healthState: "not_configured",
        lastSyncAt: null,
        nextSyncAt: null,
        intervalMs: 60_000,
        itemCount: 0,
        lastError: null,
        consecutiveFailures: 0,
        depth: "summary" as const,
        enabled: true,
      },
    ]);
    const labelsWith = async (cfg: Record<string, unknown>): Promise<string[]> => {
      const f = makeFixture({
        cfg,
        openClient: makeFakeClient({ connectorListStatus } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const rows = (await f.treeProviders.get("nimbus.connectorsView")?.getChildren()) ?? [];
      return (rows as Array<{ label: string }>).map((r) => r.label);
    };
    expect(await labelsWith({ "connectors.showUnconfigured": true })).toEqual(["airflow"]);
    expect((await labelsWith({}))[0]).toBe("No connectors configured");
  });
});

describe("chat panel messages that carry nothing usable", () => {
  const handler = (f: Captured): ((msg: unknown) => void) => {
    const h = f.webviewMessageHandlers.at(-1);
    if (h === undefined) throw new Error("no webview message handler registered");
    return h;
  };

  test("a submitAsk with blank or non-string text starts no stream", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({ openClient: makeFakeClient({ askStream } as never) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.newConversation")();
    handler(f)({ type: "submitAsk", text: "   " });
    handler(f)({ type: "submitAsk", text: 42 });
    handler(f)({ type: "submitAsk" });
    await flush();
    expect(askStream).not.toHaveBeenCalled();
    // The positive control: the same handler does start a stream for real text.
    handler(f)({ type: "submitAsk", text: "why is p99 up?" });
    await flush();
    expect(askStream).toHaveBeenCalledTimes(1);
  });

  test("a submitAsk after the Gateway dropped and the panel was rebuilt says so", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({ openClient: connectsOnce(makeFakeClient({ askStream } as never)) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.newConversation")();
    const fire = handler(f);
    f.disposeChatPanel(); // drops the cached controller
    await cmd(f, "nimbus.reconnect")(); // and the Gateway with it
    fire({ type: "submitAsk", text: "still there?" });
    await flush();
    expect(f.errorMessages).toContain(NOT_CONNECTED_YET);
    expect(askStream).not.toHaveBeenCalled();
    teardown(f);
  });

  test("a hitlResponse with no request id resolves nothing; an unknown decision resolves without answering", async () => {
    const { f } = makeInlineHitlFixture();
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.ask")();
    await flush();
    handle.fireHitl({
      requestId: "req-z",
      prompt: "Allow?",
      streamId: "s-inline",
    } as Parameters<typeof handle.fireHitl>[0]);
    await flush();

    handler(f)({ type: "hitlResponse", requestId: "", decision: "approve" });
    await flush();
    // Still pending: showPendingHitl reveals the panel only while one is.
    const revealsBefore = f.panelRevealedCount;
    await cmd(f, "nimbus.showPendingHitl")();
    expect(f.panelRevealedCount).toBe(revealsBefore + 1);

    // Neither "approve" nor "reject": resolved as no decision, so nothing is
    // sent — and the request is no longer pending.
    handler(f)({ type: "hitlResponse", requestId: "req-z", decision: "maybe" });
    await flush();
    expect(f.outputAppendLines.some((l) => l.includes("HITL sendResponse failed"))).toBe(false);
    const revealsAfter = f.panelRevealedCount;
    await cmd(f, "nimbus.showPendingHitl")();
    expect(f.panelRevealedCount).toBe(revealsAfter);
  });

  test("an openExternal with no url opens nothing", async () => {
    const openExternal = vi.spyOn(env, "openExternal");
    try {
      const f = makeFixture({});
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.newConversation")();
      handler(f)({ type: "openExternal", url: "" });
      handler(f)({ type: "openExternal" });
      await flush();
      expect(openExternal).not.toHaveBeenCalled();
    } finally {
      openExternal.mockRestore();
    }
  });

  test("a detachContext with no id detaches nothing", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      activeEditor: {
        text: "line0\nline1\n",
        selectionText: "line1",
        empty: false,
        fileName: "/home/dev/proj/src/a.ts",
      },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachSelectionToAsk")();
    const id = lastAttachments(f)?.chips[0]?.id ?? "";
    expect(id.length).toBeGreaterThan(0);
    const postsBefore = f.postedToWebview.length;
    handler(f)({ type: "detachContext", id: "" });
    await flush();
    expect(f.postedToWebview).toHaveLength(postsBefore);
    handler(f)({ type: "detachContext", id });
    await flush();
    expect(lastAttachments(f)?.chips).toEqual([]);
  });
});

describe("chat commands while disconnected", () => {
  const ITEM = { payload: { id: "gdrive:1", name: "Q3 Deck", service: "gdrive" } };
  const SELECTION = {
    text: "const a = 1;",
    selectionText: "const a = 1;",
    empty: false,
    fileName: "/home/dev/proj/a.ts",
  };
  test.each([
    ["nimbus.ask", [], { inputBoxAnswers: ["what changed?"] }],
    [
      "nimbus.askAboutSelection",
      [],
      { inputBoxAnswers: ["Explain this:"], activeEditor: SELECTION },
    ],
    ["nimbus.attachSelectionToAsk", [], { activeEditor: SELECTION }],
    ["nimbus.attachIndexItemToAsk", [ITEM], {}],
    ["nimbus.askAboutIndexItem", [ITEM], {}],
    ["nimbus.openSession", ["s-1"], {}],
    ["nimbus.openAgentChat", [{ id: "ops", label: "Ops" }], {}],
  ] as const)("%s says the Gateway is not connected and opens no panel", async (id, args, opts) => {
    const f = makeFixture({ ...opts, openClient: disconnectedClient() } as Parameters<
      typeof makeFixture
    >[0]);
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, id)(...args);
    expect(f.errorMessages).toEqual([NOT_CONNECTED_YET]);
    expect(f.postedToWebview).toEqual([]);
    expect(f.webviewMessageHandlers).toEqual([]);
    teardown(f);
  });

  test("findRelatedFromIndex and openEgressEntry ignore an argument they cannot read", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.findRelatedFromIndex")({ payload: { nope: true } });
    await cmd(f, "nimbus.openEgressEntry")({ nope: true });
    expect(f.quickPicks).toHaveLength(0);
    expect(f.openedDocs).toEqual([]);
    expect(f.errorMessages).toEqual([]);
  });
});

describe("a chat panel that outlives its Gateway", () => {
  test("resuming a session after a reconnect failed says so, and never reaches the stale client", async () => {
    // The controller is cached for the life of the panel, so it must resolve
    // the client per call. Here the live client is gone; a call through a
    // captured one would hit a closed pipe.
    const getSessionTranscript = vi.fn(async () => ({
      sessionId: "s-9",
      turns: [],
      hasMore: false,
    }));
    const f = makeFixture({
      openClient: connectsOnce(makeFakeClient({ getSessionTranscript } as never)),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.newConversation")();
    await cmd(f, "nimbus.reconnect")();
    await cmd(f, "nimbus.openSession")("s-9");
    expect(getSessionTranscript).not.toHaveBeenCalled();
    expect(f.postedToWebview.at(-1)).toEqual({ type: "emptyState", sub: "no-transcript" });
    expect(
      f.outputAppendLines.some((l) =>
        l.includes(
          'getSessionTranscript failed: Nimbus is not connected to the Gateway. Run "Nimbus: Reconnect to Gateway".',
        ),
      ),
    ).toBe(true);
    teardown(f);
  });
});
