import type {
  ExtensionToWebview,
  IndexState,
  MentionItem,
  WebviewToExtension,
} from "../chat-protocol.js";
import { parseDroppedUris } from "../drop.js";
import { findMentionQuery } from "../mention.js";
import {
  orderMentionItems,
  renderChips,
  renderEmptyState,
  renderHitlCard,
  renderMentionList,
  renderSubTaskRow,
  renderSuggestion,
  renderTurn,
  renderTurnChips,
} from "./render.js";

interface VsCodeApi {
  postMessage(msg: WebviewToExtension): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();

interface Refs {
  transcript: HTMLElement;
  subTaskList: HTMLElement;
  emptyMount: HTMLElement;
  hitlMount: HTMLElement;
  form: HTMLFormElement;
  input: HTMLTextAreaElement;
  send: HTMLButtonElement;
  stop: HTMLButtonElement;
  status: HTMLElement;
  attachMount: HTMLElement;
  attachBtn: HTMLButtonElement;
  footer: HTMLElement;
  suggestMount: HTMLElement;
  mentionMount: HTMLElement;
}

function refs(): Refs {
  return {
    transcript: must("#transcript"),
    subTaskList: must("#subtask-list"),
    emptyMount: must("#empty-mount"),
    hitlMount: must("#hitl-mount"),
    form: must<HTMLFormElement>("#input-form"),
    input: must<HTMLTextAreaElement>("#input-text"),
    send: must<HTMLButtonElement>("#input-send"),
    stop: must<HTMLButtonElement>("#input-stop"),
    status: must("#status"),
    attachMount: must("#attach-mount"),
    attachBtn: must<HTMLButtonElement>("#attach-btn"),
    footer: must("#footer"),
    suggestMount: must("#suggest-mount"),
    mentionMount: must("#mention-mount"),
  };
}

function must<T extends Element = HTMLElement>(sel: string): T {
  const el = document.querySelector<T>(sel);
  if (el === null) throw new Error(`webview shell missing required selector: ${sel}`);
  return el;
}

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

const MENTION_DEBOUNCE_MS = 120;

// The @-mention dropdown's state. `start` is the `@` of the active trigger
// (undefined when none); `dismissed` is the `@` Esc closed, which stays closed
// until the trigger goes away or a different `@` appears.
interface MentionState {
  open: boolean;
  start: number | undefined;
  scheduled: string | undefined;
  dismissed: number | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
  seq: number;
  lastRenderedSeq: number;
  /** Replies at or below this seq were posted for a trigger since closed. */
  fence: number;
  items: MentionItem[];
  indexState: IndexState;
  active: number;
}

const mention: MentionState = {
  open: false,
  start: undefined,
  scheduled: undefined,
  dismissed: undefined,
  timer: undefined,
  seq: 0,
  lastRenderedSeq: 0,
  fence: 0,
  items: [],
  indexState: "skipped",
  active: -1,
};

// The generation of the suggestion on screen; undefined when none is shown.
let suggestionGen: number | undefined;
// Drag-depth counter: dragleave fires on every child crossed, so the hover
// state is on while the count is positive.
let dragDepth = 0;

// Finalize the in-flight turn and append a "Stopped" marker. Extracted from
// applyMessage's switch to keep that function's cognitive complexity in bounds.
function applyCancelled(r: Refs): void {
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

function applyHydrate(r: Refs, msg: Extract<ExtensionToWebview, { type: "hydrate" }>): void {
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

function applyUserMessage(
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

function applySubTask(r: Refs, msg: Extract<ExtensionToWebview, { type: "subTask" }>): void {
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

function applyError(r: Refs, message: string): void {
  finalizeStreamingTurn(r);
  const article = document.createElement("article");
  article.className = "turn turn-error";
  article.setAttribute("role", "alert");
  article.textContent = `Error: ${message}`;
  r.transcript.append(article);
  setStreaming(r, false);
}

function applyMessage(r: Refs, msg: ExtensionToWebview): void {
  switch (msg.type) {
    case "reset":
      r.transcript.replaceChildren();
      r.subTaskList.replaceChildren();
      r.hitlMount.replaceChildren();
      r.emptyMount.replaceChildren();
      r.emptyMount.insertAdjacentHTML("beforeend", renderEmptyState({ sub: "no-transcript" }));
      state.streamingText = "";
      state.pendingTurnChipsHtml = undefined;
      setStreaming(r, false);
      // The suggestion is NOT cleared: like #attach-mount it is host-owned,
      // and the host posts the new conversation's suggestion just before its
      // "reset" (leaveConversation → onAttachmentsChanged, then reset).
      // closeMention fences off every query posted so far: a late answer to
      // one of them must not render into the new conversation's dropdown.
      closeMention(r);
      mention.dismissed = undefined;
      return;
    case "mentionResults":
      applyMentionResults(r, msg);
      return;
    case "suggestion":
      r.suggestMount.innerHTML = renderSuggestion(msg.chip);
      suggestionGen = msg.chip === undefined ? undefined : msg.gen;
      return;
    case "hydrate":
      applyHydrate(r, msg);
      return;
    case "userMessage":
      applyUserMessage(r, msg);
      return;
    case "token": {
      state.streamingText += msg.text;
      const target = r.transcript.querySelector('div.markdown[data-streaming="1"]');
      if (target !== null) {
        target.innerHTML = renderTurnBodyHtml(state.streamingText);
      }
      scrollToBottom(r);
      return;
    }
    case "subTask":
      applySubTask(r, msg);
      return;
    case "hitlInline":
      r.hitlMount.replaceChildren();
      r.hitlMount.insertAdjacentHTML(
        "beforeend",
        renderHitlCard({
          requestId: msg.requestId,
          prompt: msg.prompt,
          ...(msg.details === undefined ? {} : { details: msg.details }),
        }),
      );
      scrollToBottom(r);
      return;
    case "done":
      finalizeStreamingTurn(r);
      setStreaming(r, false);
      return;
    case "cancelled":
      applyCancelled(r);
      return;
    case "error":
      applyError(r, msg.message);
      return;
    case "emptyState":
      r.transcript.replaceChildren();
      r.emptyMount.replaceChildren();
      r.emptyMount.insertAdjacentHTML(
        "beforeend",
        renderEmptyState({
          sub: msg.sub,
          ...(msg.socketPath === undefined ? {} : { socketPath: msg.socketPath }),
        }),
      );
      return;
    case "attachments":
      // Full replace, not a patch — this container renders exactly what the
      // host resolved, on every post, and computes nothing itself.
      r.attachMount.innerHTML = renderChips(msg.chips, msg.totalChars, msg.provisional);
      return;
    case "turnAttachments":
      // Buffered, not rendered yet — see State.pendingTurnChipsHtml.
      state.pendingTurnChipsHtml = renderTurnChips(msg.chips);
      return;
    case "turnAttachmentsFailed":
      state.pendingTurnChipsHtml = undefined;
      return;
    case "themeChange":
      return;
  }
}

function applyMentionResults(
  r: Refs,
  msg: Extract<ExtensionToWebview, { type: "mentionResults" }>,
): void {
  if (msg.seq < mention.lastRenderedSeq || msg.seq <= mention.fence) return;
  if (mention.start === undefined || mention.dismissed === mention.start) return;
  mention.lastRenderedSeq = msg.seq;
  mention.items = orderMentionItems(msg.items);
  mention.indexState = msg.indexState;
  // The first row starts highlighted, as in most mention menus, so Enter or
  // Tab takes it straight away; Esc closes the list and Enter is a newline again.
  mention.active = mention.items.length > 0 ? 0 : -1;
  mention.open = true;
  renderMention(r);
}

function renderMention(r: Refs): void {
  r.mentionMount.innerHTML = renderMentionList(mention.items, mention.indexState, mention.active);
  r.input.setAttribute("aria-expanded", "true");
  if (mention.active >= 0) {
    r.input.setAttribute("aria-activedescendant", `mention-opt-${mention.active}`);
    // The list is height-capped: keep the keyboard's choice visible, since
    // Enter accepts it whether or not it is on screen.
    const opt = r.mentionMount.querySelector<HTMLElement>(`#mention-opt-${mention.active}`);
    if (typeof opt?.scrollIntoView === "function") opt.scrollIntoView({ block: "nearest" });
  } else {
    r.input.removeAttribute("aria-activedescendant");
  }
}

// Closes the dropdown and forgets the trigger and any pending query, fencing
// off replies to queries already posted: one arriving after a new `@` was
// typed belongs to the closed trigger, not the new one. Callers that need
// `dismissed` set it themselves.
function closeMention(r: Refs): void {
  mention.fence = mention.seq;
  if (mention.timer !== undefined) clearTimeout(mention.timer);
  mention.timer = undefined;
  mention.scheduled = undefined;
  mention.start = undefined;
  mention.open = false;
  mention.items = [];
  mention.active = -1;
  r.mentionMount.replaceChildren();
  r.input.setAttribute("aria-expanded", "false");
  r.input.removeAttribute("aria-activedescendant");
}

// Re-reads the trigger at the caret: on input, caret moves and clicks.
function updateMention(r: Refs): void {
  const caret = r.input.selectionStart ?? r.input.value.length;
  const m = findMentionQuery(r.input.value, caret);
  if (m === undefined) {
    closeMention(r);
    mention.dismissed = undefined;
    return;
  }
  if (mention.dismissed !== undefined && mention.dismissed !== m.start) {
    mention.dismissed = undefined;
  }
  if (mention.dismissed === m.start) {
    closeMention(r);
    return;
  }
  // A different `@` (one edit can move it, e.g. a paste) is a new trigger:
  // the old one's rows and in-flight replies must not be pickable for it.
  if (mention.start !== undefined && mention.start !== m.start) closeMention(r);
  mention.start = m.start;
  const scheduledKey = `${m.start}:${m.query}`;
  if (mention.scheduled === scheduledKey) return;
  mention.scheduled = scheduledKey;
  if (mention.timer !== undefined) clearTimeout(mention.timer);
  // While this query is in flight the previous rows stay on screen.
  mention.timer = setTimeout(() => {
    mention.timer = undefined;
    mention.seq += 1;
    vscode.postMessage({ type: "mentionQuery", seq: mention.seq, query: m.query });
  }, MENTION_DEBOUNCE_MS);
}

function acceptMention(r: Refs, key: string): void {
  const start = mention.start;
  if (start === undefined) return;
  const caret = r.input.selectionStart ?? r.input.value.length;
  const value = r.input.value;
  r.input.value = value.slice(0, start) + value.slice(Math.max(caret, start));
  r.input.setSelectionRange(start, start);
  closeMention(r);
  mention.dismissed = undefined;
  vscode.postMessage({ type: "mentionPick", key });
}

// Keydown while the dropdown is open. Returns true when the key was consumed.
function handleMentionKey(r: Refs, e: KeyboardEvent): boolean {
  // Enter during IME composition commits the composition, not a row.
  if (e.isComposing) return false;
  if (!mention.open) {
    // Esc on a trigger whose dropdown has not opened yet (debounce pending or
    // awaiting results) dismisses that `@` too, so results cannot pop it open.
    if (e.key === "Escape" && mention.start !== undefined) {
      const start = mention.start;
      closeMention(r);
      mention.dismissed = start;
      return true;
    }
    return false;
  }
  const count = mention.items.length;
  switch (e.key) {
    case "ArrowDown":
    case "ArrowUp": {
      if (count === 0) return false;
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      const from = mention.active < 0 && step < 0 ? count : mention.active;
      mention.active = (from + step + count) % count;
      renderMention(r);
      return true;
    }
    case "Enter":
    case "Tab": {
      const item = mention.items[mention.active];
      if (item === undefined) return false;
      e.preventDefault();
      acceptMention(r, item.key);
      return true;
    }
    case "Escape": {
      e.preventDefault();
      const start = mention.start;
      closeMention(r);
      mention.dismissed = start;
      return true;
    }
    default:
      return false;
  }
}

// Keys whose keyup must not re-read the trigger: the dropdown's own keys.
const MENTION_NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape"]);

const URI_LIST_TYPES = ["text/uri-list", "application/vnd.code.uri-list"] as const;

function carriesUris(e: DragEvent): boolean {
  const types = e.dataTransfer?.types;
  if (types === undefined) return false;
  return URI_LIST_TYPES.some((t) => Array.from(types).includes(t));
}

function setDragDepth(r: Refs, depth: number): void {
  dragDepth = Math.max(0, depth);
  r.footer.classList.toggle("drop-hover", dragDepth > 0);
}

function handleDrop(r: Refs, e: DragEvent): void {
  if (!carriesUris(e)) return;
  e.preventDefault();
  setDragDepth(r, 0);
  const dt = e.dataTransfer;
  if (dt === null) return;
  let list = "";
  for (const t of URI_LIST_TYPES) {
    list = dt.getData(t);
    if (list !== "") break;
  }
  const uris = parseDroppedUris(list);
  if (uris.length > 0) vscode.postMessage({ type: "dropFiles", uris });
}

function wireComposerExtras(r: Refs): void {
  r.input.setAttribute("aria-autocomplete", "list");
  r.input.setAttribute("aria-controls", "mention-list");
  r.input.setAttribute("aria-expanded", "false");

  r.input.addEventListener("input", () => updateMention(r));
  r.input.addEventListener("click", () => updateMention(r));
  r.input.addEventListener("keyup", (e) => {
    if (!MENTION_NAV_KEYS.has(e.key)) updateMention(r);
  });
  r.input.addEventListener("blur", () => closeMention(r));

  // mousedown, not click: preventDefault keeps focus in the textarea, so its
  // blur cannot close the dropdown before the pick lands.
  r.mentionMount.addEventListener("mousedown", (e) => {
    const target = e.target as HTMLElement | null;
    const row = target?.closest<HTMLElement>('li[role="option"][data-key]');
    if (row === null || row === undefined) return;
    e.preventDefault();
    const key = row.dataset["key"];
    if (typeof key === "string") acceptMention(r, key);
  });

  // Prevented on the whole footer, the textarea included — otherwise the
  // browser pastes the URI text into it.
  r.footer.addEventListener("dragenter", (e) => {
    if (carriesUris(e)) setDragDepth(r, dragDepth + 1);
  });
  r.footer.addEventListener("dragleave", (e) => {
    if (carriesUris(e)) setDragDepth(r, dragDepth - 1);
  });
  r.footer.addEventListener("dragover", (e) => {
    if (carriesUris(e)) e.preventDefault();
  });
  r.footer.addEventListener("drop", (e) => handleDrop(r, e));
}

function handleSuggestionClick(target: HTMLElement): boolean {
  const chip = target.closest<HTMLButtonElement>("button.chip-suggest");
  if (chip === null) return false;
  if (suggestionGen !== undefined) {
    vscode.postMessage({ type: "acceptSuggestion", gen: suggestionGen });
  }
  return true;
}

function finalizeStreamingTurn(r: Refs): void {
  const target = r.transcript.querySelector<HTMLElement>('div.markdown[data-streaming="1"]');
  if (target !== null) {
    delete target.dataset["streaming"];
    target.innerHTML = renderTurnBodyHtml(state.streamingText);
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

function setStreaming(r: Refs, streaming: boolean): void {
  state.streaming = streaming;
  r.send.disabled = streaming;
  r.stop.disabled = !streaming;
  r.status.textContent = streaming ? "Streaming…" : "";
}

function scrollToBottom(r: Refs): void {
  r.transcript.scrollTop = r.transcript.scrollHeight;
}

function cssEscape(s: string): string {
  return s.replaceAll(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
}

function bootstrap(): void {
  const r = refs();

  r.emptyMount.insertAdjacentHTML("beforeend", renderEmptyState({ sub: "no-transcript" }));
  setStreaming(r, false);

  r.form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (state.streaming) return;
    const text = r.input.value.trim();
    if (text.length === 0) return;
    vscode.postMessage({ type: "submitAsk", text });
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
    handleMentionKey(r, e);
  });
  wireComposerExtras(r);

  r.stop.addEventListener("click", () => {
    if (!state.streaming) return;
    r.stop.disabled = true;
    r.status.textContent = "Stopping…";
    vscode.postMessage({ type: "stopStream" });
  });

  // Wired here on the host's behalf; the host command it triggers lands in a
  // later task, so this posts into what is currently a no-op.
  r.attachBtn.addEventListener("click", () => {
    vscode.postMessage({ type: "openAttachPicker" });
  });

  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (target === null) return;
    if (handleHitlButtonClick(target)) return;
    if (handleChipRemoveClick(target)) return;
    if (handleSuggestionClick(target)) return;
    handleEmptyStateActionClick(target);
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

  vscode.postMessage({ type: "ready" });
}

function mkStub(text: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "hitl-stub";
  el.textContent = text;
  return el;
}

function handleHitlButtonClick(target: HTMLElement): boolean {
  const decisionBtn = target.closest<HTMLButtonElement>("button.hitl-btn[data-decision]");
  if (decisionBtn === null) return false;
  const requestId = decisionBtn.dataset["requestId"];
  const decision = decisionBtn.dataset["decision"];
  if (typeof requestId !== "string") return true;
  if (decision !== "approve" && decision !== "reject") return true;
  vscode.postMessage({ type: "hitlResponse", requestId, decision });
  const card = decisionBtn.closest<HTMLElement>(".hitl-card");
  if (card !== null) {
    const verb = decision === "approve" ? "approved" : "rejected";
    card.replaceWith(mkStub(`Decision recorded: ${verb}`));
  }
  return true;
}

// Live composer chips carry a remove control; sent-turn chips carry the same
// markup but are hidden via `.turn-chips .chip-remove { display: none; }`, so
// they are inert to a real click. A stray post here (e.g. a synthesized turn
// chip id that matches nothing in the live attachment set) is a harmless
// no-op on the host side.
function handleChipRemoveClick(target: HTMLElement): boolean {
  const removeBtn = target.closest<HTMLButtonElement>("button.chip-remove");
  if (removeBtn === null) return false;
  const id = removeBtn.dataset["id"];
  if (typeof id !== "string") return true;
  vscode.postMessage({ type: "detachContext", id });
  return true;
}

function handleEmptyStateActionClick(target: HTMLElement): void {
  const btn = target.closest<HTMLButtonElement>("button[data-action]");
  if (btn === null) return;
  const action = btn.dataset["action"];
  if (action === "openLogs") {
    vscode.postMessage({ type: "openLogs" });
  } else if (action === "startGateway") {
    vscode.postMessage({ type: "startGateway" });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}
