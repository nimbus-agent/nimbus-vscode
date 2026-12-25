// Approvals routed inline to the chat panel or to a notification, and the webview that answers them.

import { describe, expect, test, vi } from "vitest";
import { env } from "vscode";
import { activateWithDeps } from "../../../src/extension.js";
import { cmd, flush, makeFixture, waitForConnect } from "./activation-fixture.js";
import { doneAskStream } from "./fake-ask-stream.js";
import { type ClientLike, disconnectedClient, makeFakeClient } from "./fake-gateway-client.js";
import { makeInlineHitlFixture } from "./inline-hitl-fixture.js";

describe("activateWithDeps", () => {
  test("nimbus.showPendingHitl does nothing when no consent is pending", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.showPendingHitl")();
    expect(f.panelRevealedCount).toBe(0);
  });

  test("fireHitl routes a request through the router without throwing", async () => {
    const f = makeFixture({});
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(() =>
      handle.fireHitl({
        requestId: "req-1",
        prompt: "Allow file write?",
      } as Parameters<typeof handle.fireHitl>[0]),
    ).not.toThrow();
  });

  test("falls back to the real VS Code webview chat panel when none is injected", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      realChatPanel: true,
      inputBoxAnswers: ["hi"],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // Drives createRealChatPanelFactory → createWebviewPanel → renderChatHtml →
    // wrapWebviewPanel, then a full ChatController.start() over the wrapper.
    await expect(cmd(f, "nimbus.ask")()).resolves.toBeUndefined();
    expect(askStream).toHaveBeenCalledTimes(1);
  });

  test("the openExternal webview message logs a warning when the OS declines", async () => {
    const spy = vi.spyOn(env, "openExternal").mockRejectedValue(new Error("nope"));
    const f = makeFixture({
      inputBoxAnswers: ["hi"],
      openClient: makeFakeClient({ askStream: doneAskStream() } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.ask")(); // creates the controller → registers the webview handler
    const fire = f.webviewMessageHandlers[0];
    if (fire === undefined) throw new Error("no webview message handler registered");
    fire({ type: "openExternal", url: "https://example.com" });
    await new Promise((r) => setTimeout(r, 0));
    expect(f.outputAppendLines.some((l) => l.includes("openExternal failed"))).toBe(true);
    spy.mockRestore();
  });

  test("a webview hitlResponse resolves the matching pending inline HITL prompt and sends the decision", async () => {
    const { f, askStream } = makeInlineHitlFixture();
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.ask")(); // starts+registers the stream for HITL; never resolves
    await flush();
    expect(askStream).toHaveBeenCalledTimes(1);

    handle.fireHitl({
      requestId: "req-x",
      prompt: "Allow?",
      streamId: "s-inline",
    } as Parameters<typeof handle.fireHitl>[0]);
    await flush();
    // Routed inline (the panel is visible+focused and the stream is
    // registered) rather than as a toast/modal.
    expect(f.deps.window.showInformationMessage).not.toHaveBeenCalled();

    const fire = f.webviewMessageHandlers.at(-1);
    if (fire === undefined) throw new Error("no webview message handler registered");
    fire({ type: "hitlResponse", requestId: "req-x", decision: "approve" });
    await flush();

    // The fake client has no `consentRespond`, so the send throws and the failure is
    // logged rather than silently dropped, proving sendResponse actually ran.
    expect(f.outputAppendLines.some((l) => l.includes("HITL sendResponse failed"))).toBe(true);
  });

  /**
   * A Gateway that names the stream: the first thing an answer does is ask, on
   * subscribeHitl and on the stream itself, before the panel has read an event.
   */
  function askingClient(consentRespond: ReturnType<typeof vi.fn>) {
    let push: (req: unknown) => void = () => undefined;
    const request = { requestId: "req-both", prompt: "Post it?" };
    return makeFakeClient({
      consentRespond,
      subscribeHitl: (cb: (req: unknown) => void) => {
        push = cb;
        return { dispose: () => undefined };
      },
      askStream: () => {
        let release: (v: unknown) => void = () => undefined;
        let asked = false;
        return {
          streamId: "s-both",
          cancel: async () => release({ value: undefined, done: true }),
          [Symbol.asyncIterator]: () => ({
            next: async () => {
              if (asked) return await new Promise((r) => (release = r));
              asked = true;
              push({ ...request, streamId: "s-both" });
              return { value: { type: "hitlBatch", ...request }, done: false };
            },
          }),
        };
      },
    } as unknown as Partial<ClientLike>);
  }

  test("a request that arrives on both channels is asked once and answered once", async () => {
    const consentRespond = vi.fn(async () => ({ ok: true }));
    const f = makeFixture({
      inputBoxAnswers: ["hi"],
      panelVisible: true,
      panelActive: true,
      openClient: askingClient(consentRespond),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.ask")();
    await flush();
    await flush();
    const cards = f.postedToWebview.filter((m) => (m as { type: string }).type === "hitlInline");
    expect(cards).toHaveLength(1);
    expect(f.deps.window.showInformationMessage).not.toHaveBeenCalled();
    f.webviewMessageHandlers.at(-1)?.({
      type: "hitlResponse",
      requestId: "req-both",
      decision: "approve",
    });
    await flush();
    expect(consentRespond).toHaveBeenCalledTimes(1);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("Stop with an approval open answers nothing and leaves none pending", async () => {
    const consentRespond = vi.fn(async () => ({ ok: true }));
    const f = makeFixture({
      inputBoxAnswers: ["hi"],
      panelVisible: true,
      panelActive: true,
      openClient: askingClient(consentRespond),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.ask")();
    await flush();
    await flush();
    const revealed = f.panelRevealedCount;
    await cmd(f, "nimbus.showPendingHitl")();
    expect(f.panelRevealedCount).toBe(revealed + 1);
    f.webviewMessageHandlers.at(-1)?.({ type: "stopStream" });
    await flush();
    await flush();
    await cmd(f, "nimbus.showPendingHitl")();
    expect(f.panelRevealedCount).toBe(revealed + 1);
    expect(consentRespond).not.toHaveBeenCalled();
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("an ordinary approval is answered with answerSource human and no typed text", async () => {
    const consentRespond = vi.fn(async () => ({ ok: true }));
    const f = makeFixture({
      errorMessageClicks: ["Approve"],
      openClient: makeFakeClient({ consentRespond } as unknown as Partial<ClientLike>),
    });
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    handle.fireHitl({ requestId: "req-h", prompt: "Allow?" } as Parameters<
      typeof handle.fireHitl
    >[0]);
    await flush();
    expect(consentRespond).toHaveBeenCalledWith({
      requestId: "req-h",
      approved: true,
      answerSource: "human",
    });
  });

  test("a type-to-confirm request opens an unfilled input box and sends the typed text unchanged", async () => {
    const consentRespond = vi.fn(async () => ({ ok: true }));
    const f = makeFixture({
      inputBoxAnswers: ["  github/merge Org/Repo#7 "],
      infoMessageClicks: ["Approve"],
      openClient: makeFakeClient({ consentRespond } as unknown as Partial<ClientLike>),
    });
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    handle.fireHitl({
      requestId: "req-t",
      prompt: "Merge it?",
      confirmText: "github/merge org/repo#7",
    } as Parameters<typeof handle.fireHitl>[0]);
    await flush();
    // No button surface was offered, and the box was not pre-filled.
    expect(f.deps.window.showInformationMessage).not.toHaveBeenCalled();
    const box = (f.deps.window.showInputBox as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as { title: string; prompt: string; value?: string };
    expect(box.value).toBeUndefined();
    // The text to type is in the title, which VS Code shows literally.
    expect(box.title).toContain("github/merge org/repo#7");
    expect(box.prompt).toContain("Merge it?");
    // Sent exactly as typed (a mismatch is the Gateway's to refuse), never auto-corrected.
    expect(consentRespond).toHaveBeenCalledWith({
      requestId: "req-t",
      approved: true,
      typed: "  github/merge Org/Repo#7 ",
      answerSource: "human",
    });
  });

  test("dismissing the input box of a type-to-confirm request rejects it", async () => {
    const consentRespond = vi.fn(async () => ({ ok: true }));
    const f = makeFixture({
      inputBoxAnswers: [undefined],
      infoMessageClicks: ["Approve"],
      openClient: makeFakeClient({ consentRespond } as unknown as Partial<ClientLike>),
    });
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    handle.fireHitl({
      requestId: "req-d",
      prompt: "Merge it?",
      confirmText: "github/merge org/repo#7",
    } as Parameters<typeof handle.fireHitl>[0]);
    await flush();
    expect(consentRespond).toHaveBeenCalledWith({
      requestId: "req-d",
      approved: false,
      answerSource: "human",
    });
  });
  test("an approved HITL request while disconnected is dropped with a warning, not sent", async () => {
    const f = makeFixture({ openClient: disconnectedClient(), errorMessageClicks: ["Approve"] });
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    handle.fireHitl({
      requestId: "req-disc",
      prompt: "Allow?",
    } as Parameters<typeof handle.fireHitl>[0]);
    await flush();
    expect(f.deps.window.showErrorMessage).toHaveBeenCalled(); // routed via toast
    expect(
      f.outputAppendLines.some((l) => l.includes("HITL response dropped: no Gateway connection")),
    ).toBe(true);
    expect(f.warnMessages.some((m) => m.includes("Nothing was approved"))).toBe(true);
  });

  test("an answer the Gateway no longer waits for is reported, not dropped silently", async () => {
    const consentRespond = vi.fn(async () => {
      throw new Error("Unknown or foreign consent request");
    });
    const f = makeFixture({
      errorMessageClicks: ["Approve"],
      openClient: makeFakeClient({ consentRespond } as unknown as Partial<ClientLike>),
    });
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    handle.fireHitl({ requestId: "req-late", prompt: "Allow?" });
    await flush();
    expect(f.warnMessages.some((m) => m.includes("your answer came too late"))).toBe(true);
  });

  test("the pending count asks a closed question again, and View Details opens it to read", async () => {
    const consentRespond = vi.fn(async () => ({ ok: true }));
    const opened: string[] = [];
    const f = makeFixture({
      errorMessageClicks: [undefined, "Approve"],
      infoMessageClicks: ["View Details"],
      openClient: makeFakeClient({ consentRespond } as unknown as Partial<ClientLike>),
    });
    f.deps.openReadonlyJson = async (title, content, as) => {
      opened.push(`${title}|${as}|${content}`);
    };
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    handle.fireHitl({ requestId: "req-c", prompt: "Allow?", details: { path: "a.md" } });
    await flush();
    expect(consentRespond).not.toHaveBeenCalled();
    await cmd(f, "nimbus.showPendingHitl")();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toContain("Nimbus approval.txt|source|Allow?");
    expect(opened[0]).toContain('"path": "a.md"');
    expect(consentRespond).toHaveBeenCalledWith({
      requestId: "req-c",
      approved: true,
      answerSource: "human",
    });
  });

  test("disposing the chat panel resolves a pending inline HITL prompt and drops the stale controller", async () => {
    const { f, askStream } = makeInlineHitlFixture();
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.ask")();
    await flush();

    handle.fireHitl({
      requestId: "req-y",
      prompt: "Allow?",
      streamId: "s-inline",
    } as Parameters<typeof handle.fireHitl>[0]);
    await flush();
    expect(f.deps.window.showInformationMessage).not.toHaveBeenCalled();

    f.disposeChatPanel();
    await flush();

    // The pending prompt resolved with "no decision" (dispose, not a user
    // choice), so nothing was ever sent to the Gateway.
    expect(f.outputAppendLines.some((l) => l.includes("HITL sendResponse failed"))).toBe(false);

    // The stale controller must have been dropped so the next Ask builds a
    // fresh one — proven by a second, distinct askStream call rather than an
    // immediate "Stream in progress" rejection from the old controller.
    (f.deps.window.showInputBox as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      "second ask",
    );
    cmd(f, "nimbus.ask")();
    await flush();
    expect(askStream).toHaveBeenCalledTimes(2);
  });

  test("nimbus.showPendingHitl reveals the panel while its card is pending", async () => {
    const { f } = makeInlineHitlFixture();
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.ask")(); // creates+reveals the panel
    await flush();
    const revealedBefore = f.panelRevealedCount;

    // Fire, then check synchronously — handleOne's pending.set()/emitCount()
    // run before its first await, so the request is already "pending" here.
    handle.fireHitl({ requestId: "req-z", prompt: "Allow?", streamId: "s-inline" });
    await cmd(f, "nimbus.showPendingHitl")();
    expect(f.panelRevealedCount).toBeGreaterThan(revealedBefore);
  });

  test("subscribeHitl's callback routes a pushed request through the HITL router", async () => {
    let hitlCallback: ((req: { requestId: string; prompt: string }) => void) | undefined;
    const f = makeFixture({
      openClient: makeFakeClient({
        subscribeHitl: (cb: (req: { requestId: string; prompt: string }) => void) => {
          hitlCallback = cb;
          return { dispose: () => undefined };
        },
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(hitlCallback).toBeDefined();
    hitlCallback?.({ requestId: "req-live", prompt: "Allow live push?" });
    await flush();
    expect(f.errorMessages.some((m) => m.includes("Allow live push?"))).toBe(true);
  });
});
