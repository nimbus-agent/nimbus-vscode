// The chat panel double: what the host posted to the webview, how the panel was opened and revealed,
// and the handlers a test uses to speak as the webview.
import type { ChatPanel } from "../../../src/chat/chat-panel.js";
import type { ActivateDeps } from "./fake-gateway-client.js";

export function makeFakeChatPanel(opts: { panelVisible?: boolean; panelActive?: boolean }) {
  // Webview message handlers registered via panel.onMessage(), so tests can
  // simulate the chat panel posting messages back to the extension host.
  const webviewMessageHandlers: Array<(msg: unknown) => void> = [];
  const postedToWebview: unknown[] = [];
  const panelDisposeListeners: Array<() => void> = [];
  let panelCreated = false;
  let panelRevealed = 0;
  const panelRevealOpts: Array<{ preserveFocus?: boolean } | undefined> = [];
  const panelOpenOpts: Array<{ preserveFocus?: boolean } | undefined> = [];
  const chatPanel: ChatPanel = {
    reveal: (revealOpts) => {
      panelRevealed += 1;
      panelRevealOpts.push(revealOpts);
    },
    dispose: () => {
      for (const l of panelDisposeListeners) l();
    },
    panel: () => undefined,
    onDispose: (h) => {
      panelDisposeListeners.push(h);
    },
    onMessage: (h) => {
      webviewMessageHandlers.push(h);
    },
    postMessage: (msg: unknown) => {
      postedToWebview.push(msg);
      return Promise.resolve(true);
    },
    isVisible: () => opts.panelVisible ?? false,
    isActive: () => opts.panelActive ?? false,
  };

  const chatPanelFactory: NonNullable<ActivateDeps["chatPanelFactory"]> = () => ({
    createOrReveal: (openOpts?: { preserveFocus?: boolean }) => {
      panelOpenOpts.push(openOpts);
      panelCreated = true;
      return chatPanel;
    },
    current: () => (panelCreated ? chatPanel : undefined),
  });

  return {
    chatPanelFactory,
    webviewMessageHandlers,
    postedToWebview,
    panelRevealOpts,
    panelOpenOpts,
    panelRevealed: (): number => panelRevealed,
    disposeChatPanel: (): void => chatPanel.dispose(),
  };
}
