import type { ExtensionToWebview, WebviewToExtension } from "../chat-protocol.js";
import { handleClick } from "./main/actions.js";
import { wireDropZone } from "./main/drop-zone.js";
import { closeMention, handleMentionKey, wireMention } from "./main/mention-menu.js";
import { applyMessage } from "./main/messages.js";
import { type Post, refs } from "./main/refs.js";
import { isStreaming, setStreaming } from "./main/transcript.js";
import { renderEmptyState } from "./render.js";

interface VsCodeApi {
  postMessage(msg: WebviewToExtension): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();

const post: Post = (msg) => vscode.postMessage(msg);

function bootstrap(): void {
  const r = refs();

  r.emptyMount.insertAdjacentHTML("beforeend", renderEmptyState({ sub: "no-transcript" }));
  setStreaming(r, false);

  r.form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (isStreaming()) return;
    const text = r.input.value.trim();
    if (text.length === 0) return;
    post({ type: "submitAsk", text });
    r.input.value = "";
  });

  r.input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      // The dropdown closes first and nothing is accepted.
      closeMention(r);
      e.preventDefault();
      r.form.dispatchEvent(new Event("submit", { cancelable: true }));
      return;
    }
    handleMentionKey(r, e, post);
  });
  wireMention(r, post);
  wireDropZone(r, post);

  r.stop.addEventListener("click", () => {
    if (!isStreaming()) return;
    r.stop.disabled = true;
    r.status.textContent = "Stopping…";
    post({ type: "stopStream" });
  });

  // Wired here on the host's behalf; the host command it triggers lands in a
  // later task, so this posts into what is currently a no-op.
  r.attachBtn.addEventListener("click", () => {
    post({ type: "openAttachPicker" });
  });

  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (target === null) return;
    handleClick(target, post);
  });

  window.addEventListener("message", (ev) => {
    // Origin verification (CodeQL js/missing-origin-check, Sonar S2819).
    // VS Code posts host->webview messages from a `vscode-webview://<id>`
    // origin — a browser-assigned, non-spoofable opaque origin that only the
    // webview host can produce, so this is the real trust boundary. We do NOT
    // additionally require `ev.source === window.parent`: on VS Code's
    // MessageChannel transport the source is the channel port (neither
    // window.parent nor null), so that check rejected every legitimate message
    // and left the panel blank. The anchored `vscode-webview://` prefix also
    // rejects an empty/foreign origin. Kept inline so static analysis still
    // sees the origin check (see 985ab9cc).
    if (!ev.origin.startsWith("vscode-webview://")) return;
    const data = ev.data as ExtensionToWebview;
    if (data === null || typeof data !== "object" || typeof data.type !== "string") return;
    applyMessage(r, data);
  });

  post({ type: "ready" });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}
