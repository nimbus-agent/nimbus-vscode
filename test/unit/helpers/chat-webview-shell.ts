// The chat webview as the interaction tests mount it: its markup, the VS Code API it posts through,
// and messages from the host.

import type { ExtensionToWebview, WebviewToExtension } from "../../../src/chat/chat-protocol.js";

export const CHAT_SHELL = `
<main id="root">
  <section id="empty-mount"></section>
  <section id="transcript"></section>
  <section id="hitl-mount"></section>
  <footer id="footer">
    <ul id="subtask-list"></ul>
    <span id="status"></span>
    <div id="attach-row">
      <div id="suggest-mount"></div><div id="attach-mount"></div>
      <button type="button" id="attach-btn">Attach…</button>
    </div>
    <div id="mention-mount"></div>
    <form id="input-form">
      <textarea id="input-text"></textarea>
      <button type="submit" id="input-send">Send</button>
      <button type="button" id="input-stop" disabled>Stop</button>
    </form>
  </footer>
</main>
`;

// Mirror a trusted host→webview message (parent frame + vscode-webview origin).
export function dispatch(data: ExtensionToWebview): void {
  const ev = new MessageEvent("message", { origin: "vscode-webview://app", data });
  Object.defineProperty(ev, "source", { value: window.parent, configurable: true });
  globalThis.dispatchEvent(ev);
}

export function $(sel: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(sel);
  if (el === null) throw new Error(`missing selector: ${sel}`);
  return el;
}

// Puts the shell in the document and loads the webview script into it. Everything the webview posts
// to the host is pushed onto `posted`.
export async function mountChatWebview(posted: WebviewToExtension[]): Promise<void> {
  document.body.innerHTML = CHAT_SHELL;
  (
    globalThis as unknown as {
      acquireVsCodeApi: () => {
        postMessage: (m: WebviewToExtension) => void;
        getState: () => unknown;
        setState: (s: unknown) => void;
      };
    }
  ).acquireVsCodeApi = () => ({
    postMessage: (m) => {
      posted.push(m);
    },
    getState: () => undefined,
    setState: () => undefined,
  });
  await import("../../../src/chat/webview/main.js");
}
