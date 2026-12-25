// The conversation on screen: turns, the streaming reply, sub-task rows and the
// inline approval card.

import type { ExtensionToWebview } from "../../chat-protocol.js";
import { renderEmptyState, renderHitlCard, renderSubTaskRow, renderTurn } from "../render.js";
import type { Refs } from "./refs.js";

interface State {
  streamingText: string;
  streaming: boolean;
  // A resolved "turnAttachments" record arrives BEFORE the "userMessage" that
  // creates its turn bubble (the manifest must reach the webview before the
  // request leaves — see chat-controller.ts). Buffered here until that turn
  // bubble exists, so it can be spliced into the right article; a
  // "turnAttachmentsFailed" clears it unrendered when the send never went out.
  pendingTurnChipsHtml: string | undefined;
}

const state: State = {
  streamingText: "",
  streaming: false,
  pendingTurnChipsHtml: undefined,
};

// Finalize the in-flight turn and append a "Stopped" marker.
export function applyCancelled(r: Refs): void {
  if (!state.streaming) return;
  const streamingTurn = r.transcript.querySelector("article.turn-streaming");
  finalizeStreamingTurn(r);
  if (streamingTurn !== null) {
    const marker = document.createElement("div");
    marker.className = "turn-stopped-marker";
    marker.textContent = "⏹ Stopped";
    streamingTurn.appendChild(marker);
  }
  setStreaming(r, false);
}

export function applyHydrate(r: Refs, msg: Extract<ExtensionToWebview, { type: "hydrate" }>): void {
  r.transcript.replaceChildren();
  r.emptyMount.replaceChildren();
  if (msg.turns.length === 0) {
    r.emptyMount.insertAdjacentHTML("beforeend", renderEmptyState({ sub: "empty-session" }));
  }
  for (const t of msg.turns) {
    r.transcript.insertAdjacentHTML("beforeend", renderTurn(t));
  }
  scrollToBottom(r);
}

export function applyUserMessage(
  r: Refs,
  msg: Extract<ExtensionToWebview, { type: "userMessage" }>,
): void {
  r.emptyMount.replaceChildren();
  r.transcript.insertAdjacentHTML(
    "beforeend",
    renderTurn({ role: "user", text: msg.text, timestamp: Date.now() }),
  );
  // Splice the buffered turn manifest, if any, into the bubble just
  // created — the manifest belongs to THIS turn, not the general
  // transcript, and never to a turn that failed to start (see
  // "turnAttachmentsFailed").
  if (state.pendingTurnChipsHtml !== undefined) {
    r.transcript.lastElementChild?.insertAdjacentHTML("beforeend", state.pendingTurnChipsHtml);
    state.pendingTurnChipsHtml = undefined;
  }
  state.streamingText = "";
  r.transcript.insertAdjacentHTML(
    "beforeend",
    '<article class="turn turn-assistant turn-streaming"><header class="turn-header">Nimbus</header><div class="markdown" data-streaming="1"></div></article>',
  );
  setStreaming(r, true);
  scrollToBottom(r);
}

export function applySubTask(r: Refs, msg: Extract<ExtensionToWebview, { type: "subTask" }>): void {
  const row = renderSubTaskRow(msg);
  const existing = r.subTaskList.querySelector(
    `li.subtask-row[data-subtask-id="${cssEscape(msg.subTaskId)}"]`,
  );
  if (existing === null) {
    r.subTaskList.insertAdjacentHTML("beforeend", row);
  } else {
    existing.outerHTML = row;
  }
}

export function applyError(r: Refs, message: string): void {
  finalizeStreamingTurn(r);
  const article = document.createElement("article");
  article.className = "turn turn-error";
  article.setAttribute("role", "alert");
  article.textContent = `Error: ${message}`;
  r.transcript.append(article);
  setStreaming(r, false);
}

// The gateway streams "Running: <action>…" lines before a planned action's result. They are
// progress, so they go once the answer is there; with nothing after them they stay.
function withoutProgressLines(text: string): string {
  const answer = text.replace(/^(?:Running: [\w.-]+…\n+)+/, "");
  return answer.trim() === "" ? text : answer;
}

function finalizeStreamingTurn(r: Refs): void {
  const target = r.transcript.querySelector<HTMLElement>('div.markdown[data-streaming="1"]');
  if (target !== null) {
    delete target.dataset["streaming"];
    target.innerHTML = renderTurnBodyHtml(withoutProgressLines(state.streamingText));
    target.parentElement?.classList.remove("turn-streaming");
  }
  state.streamingText = "";
  r.subTaskList.replaceChildren();
  r.hitlMount.replaceChildren();
  scrollToBottom(r);
}

function renderTurnBodyHtml(text: string): string {
  const full = renderTurn({ role: "assistant", text });
  const start = full.indexOf('<div class="markdown">');
  const end = full.lastIndexOf("</div>");
  if (start < 0 || end < 0) return "";
  return full.slice(start + '<div class="markdown">'.length, end);
}

const STREAMING = "Streaming…";

export function setStreaming(r: Refs, streaming: boolean): void {
  state.streaming = streaming;
  r.send.disabled = streaming;
  r.stop.disabled = !streaming;
  r.status.textContent = streaming ? STREAMING : "";
}

function scrollToBottom(r: Refs): void {
  r.transcript.scrollTop = r.transcript.scrollHeight;
}

function cssEscape(s: string): string {
  return s.replaceAll(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
}

/** A new conversation: every part the transcript owns is cleared. */
export function applyReset(r: Refs): void {
  r.transcript.replaceChildren();
  r.subTaskList.replaceChildren();
  r.hitlMount.replaceChildren();
  r.emptyMount.replaceChildren();
  r.emptyMount.insertAdjacentHTML("beforeend", renderEmptyState({ sub: "no-transcript" }));
  state.streamingText = "";
  state.pendingTurnChipsHtml = undefined;
  setStreaming(r, false);
}

export function applyWaitingForApproval(r: Refs): void {
  if (state.streaming) r.status.textContent = "Waiting for your approval…";
}

export function applyToken(r: Refs, text: string): void {
  if (state.streaming) r.status.textContent = STREAMING;
  state.streamingText += text;
  const target = r.transcript.querySelector('div.markdown[data-streaming="1"]');
  if (target !== null) {
    target.innerHTML = renderTurnBodyHtml(state.streamingText);
  }
  scrollToBottom(r);
}

export function applyHitlInline(
  r: Refs,
  msg: Extract<ExtensionToWebview, { type: "hitlInline" }>,
): void {
  // Two tool calls can wait at once, so a card joins the others.
  for (const card of r.hitlMount.querySelectorAll<HTMLElement>(".hitl-card")) {
    if (card.dataset["requestId"] === msg.requestId) card.remove();
  }
  r.hitlMount.insertAdjacentHTML(
    "beforeend",
    renderHitlCard({
      requestId: msg.requestId,
      prompt: msg.prompt,
      ...(msg.details === undefined ? {} : { details: msg.details }),
    }),
  );
  scrollToBottom(r);
}

export function applyDone(r: Refs): void {
  finalizeStreamingTurn(r);
  setStreaming(r, false);
}

export function applyEmptyState(
  r: Refs,
  msg: Extract<ExtensionToWebview, { type: "emptyState" }>,
): void {
  r.transcript.replaceChildren();
  r.emptyMount.replaceChildren();
  r.emptyMount.insertAdjacentHTML(
    "beforeend",
    renderEmptyState({
      sub: msg.sub,
      ...(msg.socketPath === undefined ? {} : { socketPath: msg.socketPath }),
    }),
  );
}

// Buffered, not rendered yet — see State.pendingTurnChipsHtml.
export function holdTurnChips(html: string | undefined): void {
  state.pendingTurnChipsHtml = html;
}

export function isStreaming(): boolean {
  return state.streaming;
}
