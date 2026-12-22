// The @-mention dropdown: finds the trigger at the caret, asks the host for
// matches, and handles the list's keys and clicks.

import type { ExtensionToWebview, IndexState, MentionItem } from "../../chat-protocol.js";
import { findMentionQuery } from "../../mention.js";
import { orderMentionItems, renderMentionList } from "../render.js";
import type { Post, Refs } from "./refs.js";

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

export function applyMentionResults(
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
export function closeMention(r: Refs): void {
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
function updateMention(r: Refs, post: Post): void {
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
    post({ type: "mentionQuery", seq: mention.seq, query: m.query });
  }, MENTION_DEBOUNCE_MS);
}

function acceptMention(r: Refs, key: string, post: Post): void {
  const start = mention.start;
  if (start === undefined) return;
  const caret = r.input.selectionStart ?? r.input.value.length;
  const value = r.input.value;
  r.input.value = value.slice(0, start) + value.slice(Math.max(caret, start));
  r.input.setSelectionRange(start, start);
  closeMention(r);
  mention.dismissed = undefined;
  post({ type: "mentionPick", key });
}

// Keydown while the dropdown is open. Returns true when the key was consumed.
export function handleMentionKey(r: Refs, e: KeyboardEvent, post: Post): boolean {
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
      acceptMention(r, item.key, post);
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

/** The textarea's and the dropdown's listeners. */
export function wireMention(r: Refs, post: Post): void {
  r.input.setAttribute("aria-autocomplete", "list");
  r.input.setAttribute("aria-controls", "mention-list");
  r.input.setAttribute("aria-expanded", "false");

  r.input.addEventListener("input", () => updateMention(r, post));
  r.input.addEventListener("click", () => updateMention(r, post));
  r.input.addEventListener("keyup", (e) => {
    if (!MENTION_NAV_KEYS.has(e.key)) updateMention(r, post);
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
    if (typeof key === "string") acceptMention(r, key, post);
  });
}

/** A new conversation: the dropdown closes and nothing stays dismissed. */
export function forgetMention(r: Refs): void {
  closeMention(r);
  mention.dismissed = undefined;
}
