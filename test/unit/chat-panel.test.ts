import { describe, expect, test, vi } from "vitest";

import { createNoopChatPanel } from "../../src/chat/chat-panel.js";

describe("createNoopChatPanel", () => {
  test("is inert: no panel, never visible or active, postMessage resolves true", async () => {
    const p = createNoopChatPanel();
    expect(p.panel()).toBeUndefined();
    expect(p.isVisible()).toBe(false);
    expect(p.isActive()).toBe(false);
    expect(p.reveal()).toBeUndefined();
    // onMessage is a no-op sink; registering a handler must not throw.
    expect(() => p.onMessage(() => undefined)).not.toThrow();
    await expect(p.postMessage({ type: "anything" })).resolves.toBe(true);
  });

  test("runs onDispose handlers exactly once across repeated dispose() calls", () => {
    const p = createNoopChatPanel();
    const first = vi.fn();
    const second = vi.fn();
    p.onDispose(first);
    p.onDispose(second);
    p.dispose();
    p.dispose();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe("createRealChatPanelFactory focus handling", () => {
  test("a new panel is created with preserveFocus, and a reveal forwards it", async () => {
    const { window, ViewColumn } = await import("./vscode-stub.js");
    const { createRealChatPanelFactory } = await import("../../src/chat/real-chat-panel.js");
    const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
    const before = window.webviewPanels.length;
    const factory = createRealChatPanelFactory(log as never);
    const panel = factory.createOrReveal({ preserveFocus: true });
    const created = window.webviewPanels[before];
    expect(created?.show).toEqual({ viewColumn: ViewColumn.Beside, preserveFocus: true });
    const html = ((panel.panel()?.webview ?? {}) as { html?: string }).html ?? "";
    expect(html.indexOf('id="suggest-mount"')).toBeGreaterThan(-1);
    expect(html.indexOf('id="suggest-mount"')).toBeLessThan(html.indexOf('id="attach-mount"'));
    expect(html.indexOf('id="mention-mount"')).toBeGreaterThan(html.indexOf('id="attach-btn"'));
    expect(html.indexOf('id="mention-mount"')).toBeLessThan(html.indexOf('id="input-form"'));

    factory.createOrReveal({ preserveFocus: true });
    expect(created?.reveals.at(-1)).toEqual([undefined, true]);
    factory.createOrReveal();
    expect(created?.reveals.at(-1)).toEqual([undefined, false]);
    panel.dispose();
  });
});
