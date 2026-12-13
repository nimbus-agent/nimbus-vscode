import * as vscode from "vscode";
import { errMsg, type Logger } from "../logging.js";
import { renderWebviewDocument } from "../webview-document.js";
import type { ChatPanel, ChatPanelFactory, WebviewPanelLike } from "./chat-panel.js";
import { createReadyBuffer } from "./ready-buffer.js";

// The production ChatPanel/ChatPanelFactory backed by a real VS Code webview
// panel. This is thin vscode-API glue — the extension injects a fake factory in
// tests (see ActivateDeps.chatPanelFactory), so this file is exercised only by
// a smoke test and is excluded from coverage alongside vscode-shim.ts.

export function createRealChatPanelFactory(log: Logger): ChatPanelFactory {
  let current: ChatPanel | undefined;
  const mediaRoot = vscode.Uri.joinPath(vscode.Uri.file(__dirname), "..", "media");

  return {
    createOrReveal(opts?: { preserveFocus?: boolean }): ChatPanel {
      if (current !== undefined) {
        current.reveal(opts);
        return current;
      }
      const panel = vscode.window.createWebviewPanel(
        "nimbus.chat",
        "Nimbus",
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: opts?.preserveFocus ?? false },
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: [mediaRoot],
        },
      );
      panel.webview.html = renderChatHtml(panel.webview, mediaRoot);
      const wrapper = wrapWebviewPanel(panel, log, () => {
        current = undefined;
      });
      current = wrapper;
      return wrapper;
    },
    current(): ChatPanel | undefined {
      return current;
    },
  };
}

function wrapWebviewPanel(
  panel: vscode.WebviewPanel,
  log: Logger,
  onDisposed: () => void,
): ChatPanel {
  // Queue extension->webview posts until the webview's script has loaded and
  // posted "ready"; VS Code drops messages sent before then, which would lose
  // the user's first Ask. Registered before the extension wires its own
  // onMessage handler, so the flush runs ahead of any ready-triggered rehydrate.
  const buffer = createReadyBuffer((m: unknown) => panel.webview.postMessage(m));
  panel.webview.onDidReceiveMessage((msg: unknown) => buffer.observe(msg));

  const disposeListeners: Array<() => void> = [];
  panel.onDidDispose(() => {
    onDisposed();
    for (const l of disposeListeners) {
      try {
        l();
      } catch (e) {
        log.warn(`chatPanel onDispose handler threw: ${errMsg(e)}`);
      }
    }
  });
  const webviewLike = {
    cspSource: panel.webview.cspSource,
    asWebviewUri: (p: string) => panel.webview.asWebviewUri(vscode.Uri.parse(p)).toString(),
    get html(): string {
      return panel.webview.html;
    },
    set html(v: string) {
      panel.webview.html = v;
    },
    postMessage: (m: unknown) => buffer.post(m),
    onDidReceiveMessage: (h: (msg: unknown) => void) => panel.webview.onDidReceiveMessage(h),
  };
  const panelLike: WebviewPanelLike = {
    get visible(): boolean {
      return panel.visible;
    },
    get active(): boolean {
      return panel.active;
    },
    webview: webviewLike,
    reveal: (_column, preserveFocus) => panel.reveal(undefined, preserveFocus ?? false),
    dispose: () => panel.dispose(),
    onDidDispose: (h) => panel.onDidDispose(h),
    onDidChangeViewState: (h) => panel.onDidChangeViewState(h),
  };
  return {
    reveal: (opts) => panel.reveal(undefined, opts?.preserveFocus ?? false),
    dispose: () => panel.dispose(),
    panel: () => panelLike,
    onDispose: (h) => disposeListeners.push(h),
    onMessage: (h) => panel.webview.onDidReceiveMessage(h),
    postMessage: (m) => buffer.post(m),
    isVisible: () => panel.visible,
    isActive: () => panel.active,
  };
}

// The chat UI's mount points inside <main id="root">; webview/main.ts renders
// into them.
const CHAT_ROOT = `
  <section id="empty-mount" aria-live="polite"></section>
  <section id="transcript" aria-live="polite" aria-relevant="additions"></section>
  <section id="hitl-mount" aria-live="assertive"></section>
  <footer id="footer">
    <div id="status-row">
      <ul id="subtask-list"></ul>
      <span id="status"></span>
    </div>
    <div id="attach-row">
      <div id="suggest-mount"></div><div id="attach-mount"></div>
      <button type="button" id="attach-btn" title="Attach context">Attach…</button>
    </div>
    <div id="mention-mount"></div>
    <form id="input-form">
      <textarea id="input-text" rows="2" placeholder="Ask Nimbus… (Cmd/Ctrl+Enter to send)"></textarea>
      <button type="submit" id="input-send">Send</button>
      <button type="button" id="input-stop" disabled>Stop</button>
    </form>
  </footer>
`;

function renderChatHtml(webview: vscode.Webview, mediaRoot: vscode.Uri): string {
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, "webview.js"));
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, "webview.css"));
  return renderWebviewDocument({
    cspSource: webview.cspSource,
    title: "Nimbus",
    styleUri: styleUri.toString(),
    scriptUri: scriptUri.toString(),
    root: CHAT_ROOT,
  });
}
