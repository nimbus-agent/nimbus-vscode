// Ask, Ask about Selection and the chat panel: agents, conversations, and a stream already running.

import { describe, expect, test, vi } from "vitest";
import { activateWithDeps } from "../../../src/extension.js";
import { cmd, flush, makeFixture, waitForConnect } from "./activation-fixture.js";
import { doneAskStream, neverEndingAskStream } from "./fake-ask-stream.js";
import {
  type ClientLike,
  connectsOnce,
  disconnectedClient,
  makeFakeClient,
} from "./fake-gateway-client.js";

describe("activateWithDeps", () => {
  test("nimbus.ask asks the user and starts a chat stream when input is non-empty", async () => {
    const askStream = vi.fn(() => ({
      streamId: "s1",
      cancel: async () => undefined,
      [Symbol.asyncIterator]: () => ({
        next: async () => ({ value: { type: "done", reply: "", sessionId: "" }, done: false }),
      }),
    }));
    const f = makeFixture({
      inputBoxAnswers: ["what's up?"],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();

    const handler = f.commandHandlers.get("nimbus.ask");
    expect(handler).toBeDefined();
    if (handler === undefined) return;
    await handler();
    expect(askStream).toHaveBeenCalledTimes(1);
    const firstCall = askStream.mock.calls[0] as unknown as [string, ...unknown[]];
    expect(firstCall[0]).toBe("what's up?");
  });

  test("with the Gateway unreachable, Ask and Ask about Selection say so before asking for anything", async () => {
    // Asked first and refused second, the typed question was thrown away.
    const f = makeFixture({
      activeEditor: { text: "const x = 1;" },
      inputBoxAnswers: ["a question that must not be asked for"],
      openClient: disconnectedClient(),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.ask")();
    await cmd(f, "nimbus.askAboutSelection")();
    expect(f.deps.window.showInputBox).not.toHaveBeenCalled();
    expect(f.errorMessages.filter((m) => m.includes("not connected to the Gateway"))).toHaveLength(
      2,
    );
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("with the chat panel open and the Gateway gone, Ask and Ask about Selection still say so first", async () => {
    // An open panel was taken as proof of a connection, so the question was asked for and then lost.
    const askStream = doneAskStream();
    const f = makeFixture({
      activeEditor: { text: "const x = 1;" },
      inputBoxAnswers: ["first question", "must not be asked for", "nor this"],
      openClient: connectsOnce(makeFakeClient({ askStream } as Partial<ClientLike>)),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.ask")(); // the panel exists...
    expect(f.deps.window.showInputBox).toHaveBeenCalledTimes(1);
    await cmd(f, "nimbus.reconnect")(); // ...and then the Gateway goes
    await cmd(f, "nimbus.ask")();
    await cmd(f, "nimbus.askAboutSelection")();
    expect(f.deps.window.showInputBox).toHaveBeenCalledTimes(1);
    expect(f.errorMessages.filter((m) => m.includes("not connected to the Gateway"))).toHaveLength(
      2,
    );
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("nimbus.ask is a no-op when the user cancels the input box", async () => {
    const askStream = vi.fn();
    const f = makeFixture({
      inputBoxAnswers: [undefined],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();

    const handler = f.commandHandlers.get("nimbus.ask");
    if (handler === undefined) throw new Error("ask handler not registered");
    await handler();
    expect(askStream).not.toHaveBeenCalled();
  });

  test("nimbus.askAboutSelection prefixes the prompt and starts a stream", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      activeEditor: { text: "const x = 1;" },
      inputBoxAnswers: ["Explain this:"],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutSelection")();
    expect(askStream).toHaveBeenCalledTimes(1);
    expect((askStream.mock.calls[0] as unknown[])[0]).toBe(
      "Explain this:\n\nFile: untitled (plaintext)\n```plaintext\nconst x = 1;\n```",
    );
  });

  test("nimbus.askAboutSelection redacts the absolute file path", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      activeEditor: {
        text: "const x = 1",
        selectionText: "const x = 1",
        fileName: "C:\\Users\\alice\\proj\\src\\a.ts",
        languageId: "typescript",
      },
      inputBoxAnswers: ["Explain this:"],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutSelection")();
    const prompt = (askStream.mock.calls[0] as unknown[])[0] as string;
    expect(prompt).toContain("File: a.ts (typescript)");
    expect(prompt).not.toContain("alice");
  });

  test("nimbus.askAboutSelection clamps an oversized selection and warns", async () => {
    const askStream = doneAskStream();
    const huge = "x".repeat(60_000); // exceeds QUICK_ASK_MAX_CONTEXT_CHARS (50_000)
    const f = makeFixture({
      activeEditor: {
        text: huge,
        selectionText: huge,
        fileName: "/p/big.ts",
        languageId: "typescript",
      },
      inputBoxAnswers: ["Explain this:"],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutSelection")();
    const prompt = (askStream.mock.calls[0] as unknown[])[0] as string;
    expect(prompt).toContain("(truncated)");
    expect(prompt).not.toContain("x".repeat(50_001));
    expect(f.deps.window.showWarningMessage).toHaveBeenCalled();
  });

  test("nimbus.askAboutSelection errors when there is no selection", async () => {
    const f = makeFixture({ activeEditor: { text: "x", empty: true } });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutSelection")();
    expect(f.errorMessages.some((m) => m.includes("select text first"))).toBe(true);
  });

  test("nimbus.askAboutSelection is a no-op for whitespace-only selection", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      activeEditor: { text: "   \n  " },
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutSelection")();
    expect(askStream).not.toHaveBeenCalled();
    expect(f.errorMessages).toHaveLength(0);
  });

  test("nimbus.askAboutSelection aborts when the prefix prompt is cancelled", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      activeEditor: { text: "code" },
      inputBoxAnswers: [undefined],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutSelection")();
    expect(askStream).not.toHaveBeenCalled();
  });

  test("nimbus.newConversation creates the chat panel and resets without throwing", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await expect(cmd(f, "nimbus.newConversation")()).resolves.toBeUndefined();
    expect(f.panelOpenOpts).toHaveLength(1);
    expect(f.postedToWebview).toContainEqual({ type: "reset" });
  });

  test("the webview message handlers route every known message type without throwing", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      inputBoxAnswers: ["hi"],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // Running Ask creates the controller, which registers the onMessage handler.
    await cmd(f, "nimbus.ask")();
    const fire = f.webviewMessageHandlers[0];
    if (fire === undefined) throw new Error("no webview message handler registered");

    expect(() => {
      fire({ type: "ready" });
      fire({ type: "requestRehydrate" });
      fire({ type: "openLogs" });
      fire({ type: "startGateway" });
      fire({ type: "stopStream" });
      fire({ type: "hitlResponse", requestId: "x", decision: "approve" });
      fire({ type: "openExternal", url: "https://example.com" });
      fire({ type: "openAttachPicker" });
      fire({ type: "detachContext", id: "a1" });
      fire({ type: "unknownType" });
      fire("not an object");
      fire(null);
      fire({ noType: true });
    }).not.toThrow();

    // `startGateway` above kicks off a fire-and-forget reconnect
    // (closeClient -> tryConnect); let it fully settle before relying on the
    // connection again, or submitAsk can land in the brief disconnected
    // window and skip the askStream call it's here to prove happens.
    await waitForConnect();
    await waitForConnect();

    await fire({ type: "submitAsk", text: "follow-up" });
    expect(askStream.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  test("nimbus.openAgentChat scopes the next stream to the clicked agent", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      cfg: { askAgent: "default-agent" },
      openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // Primary-click shape: VS Code passes command.arguments[0] = the bare Agent
    // object (not a SidebarItem wrapper). The handler must read args[0] directly.
    await cmd(f, "nimbus.openAgentChat")({ id: "researcher", label: "Researcher" });
    // A new conversation was started; now send a message and inspect the agent.
    for (const h of f.webviewMessageHandlers) h({ type: "submitAsk", text: "hi" });
    await waitForConnect();
    const opts = askStream.mock.calls[0]?.[1] as { agent?: string } | undefined;
    expect(opts?.agent).toBe("researcher");
  });

  test("nimbus.openAgentChat is a no-op for an arg without a usable agent id", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // No id field → parseAgents drops the entry → handler returns early.
    await cmd(f, "nimbus.openAgentChat")({ label: "x" });
    for (const h of f.webviewMessageHandlers) h({ type: "submitAsk", text: "hi" });
    await waitForConnect();
    const opts = askStream.mock.calls[0]?.[1] as { agent?: string } | undefined;
    expect(opts?.agent).toBeUndefined();
  });

  test("nimbus.newConversation clears the active agent back to the default", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      cfg: { askAgent: "default-agent" },
      openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // Primary-click shape: bare Agent object.
    await cmd(f, "nimbus.openAgentChat")({ id: "researcher", label: "Researcher" });
    await cmd(f, "nimbus.newConversation")();
    for (const h of f.webviewMessageHandlers) h({ type: "submitAsk", text: "hi" });
    await waitForConnect();
    const opts = askStream.mock.calls[0]?.[1] as { agent?: string } | undefined;
    expect(opts?.agent).toBe("default-agent");
  });

  test("a chat command errors when the Gateway is not connected", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.newConversation")();
    expect(f.errorMessages.some((m) => m.includes("not connected to the Gateway"))).toBe(true);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("nimbus.askAboutSelection does nothing when the editor's selection text is not a string", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      activeEditor: { text: "const x = 1;" },
      inputBoxAnswers: ["Explain this:"],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    const editor = f.deps.window.activeTextEditor as unknown as {
      document: { getText: () => unknown };
    };
    editor.document.getText = () => undefined;
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutSelection")();
    expect(askStream).not.toHaveBeenCalled();
  });

  test("a second submitAsk while a stream is active logs the rejection instead of throwing", async () => {
    const askStream = neverEndingAskStream({});
    const f = makeFixture({
      inputBoxAnswers: ["first"],
      openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.ask")(); // starts the (never-completing) stream; don't await
    await flush();
    const fire = f.webviewMessageHandlers[0];
    if (fire === undefined) throw new Error("no webview message handler registered");
    fire({ type: "submitAsk", text: "second" });
    await flush();
    expect(
      f.outputAppendLines.some((l) => l.includes("submitAsk failed") && l.includes("in progress")),
    ).toBe(true);
    expect(askStream).toHaveBeenCalledTimes(1); // the second start() never called askStream
  });

  test("stopStream logs a warning (not a throw) when cancel() rejects", async () => {
    const askStream = neverEndingAskStream({
      cancel: async () => {
        throw new Error("cancel boom");
      },
    });
    const f = makeFixture({
      inputBoxAnswers: ["hi"],
      openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.ask")(); // never resolves; don't await
    await flush();
    const fire = f.webviewMessageHandlers[0];
    if (fire === undefined) throw new Error("no webview message handler registered");
    fire({ type: "stopStream" });
    await flush();
    expect(
      f.outputAppendLines.some((l) => l.includes("stopStream failed") && l.includes("cancel boom")),
    ).toBe(true);
  });
});
