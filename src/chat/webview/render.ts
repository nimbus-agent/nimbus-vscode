import DOMPurify from "dompurify";
import { marked } from "marked";

import { escapeHtml } from "../../html-escape.js";
import { jsonText, showControls } from "../../markdown-text.js";
import type { IndexState, MentionItem } from "../chat-protocol.js";

// Still part of this renderer's surface: the escaping every function below
// relies on is the shared one, re-exported rather than redefined here.
export { escapeHtml };

export function renderMarkdown(src: string): string {
  if (src.length === 0) return "";
  const raw = marked.parse(src, {
    async: false,
    breaks: true,
    gfm: true,
  });
  return DOMPurify.sanitize(raw);
}

export type TurnRole = "user" | "assistant";

export interface TurnRenderInput {
  role: TurnRole;
  text: string;
  timestamp?: number;
}

export function renderTurn(turn: TurnRenderInput): string {
  const stamp =
    turn.timestamp !== undefined && turn.timestamp > 0
      ? ` <time datetime="${escapeHtml(new Date(turn.timestamp).toISOString())}">${escapeHtml(formatTimestamp(turn.timestamp))}</time>`
      : "";
  if (turn.role === "user") {
    const inner = `<pre class="user-text">${escapeHtml(turn.text)}</pre>`;
    return `<article class="turn turn-user"><header class="turn-header">You${stamp}</header>${inner}</article>`;
  }
  const inner = renderMarkdown(turn.text);
  return `<article class="turn turn-assistant"><header class="turn-header">Nimbus${stamp}</header><div class="markdown">${inner}</div></article>`;
}

export interface HitlCardInput {
  requestId: string;
  prompt: string;
  details?: unknown;
}

export function renderHitlCard(req: HitlCardInput): string {
  const detailsJson =
    req.details === undefined || req.details === null
      ? ""
      : `<pre class="hitl-details">${escapeHtml(jsonText(req.details))}</pre>`;
  const id = escapeHtml(req.requestId);
  return `<section class="hitl-card" data-request-id="${id}" role="alert" aria-live="polite">
<header class="hitl-header">Consent required</header>
<p class="hitl-prompt">${escapeHtml(showControls(req.prompt))}</p>
${detailsJson}
<div class="hitl-actions">
<button class="hitl-btn hitl-approve" data-request-id="${id}" data-decision="approve">Approve</button>
<button class="hitl-btn hitl-reject" data-request-id="${id}" data-decision="reject">Reject</button>
</div>
</section>`;
}

export interface SubTaskRowInput {
  subTaskId: string;
  status: string;
  progress?: number;
}

export function renderSubTaskRow(row: SubTaskRowInput): string {
  const id = escapeHtml(row.subTaskId);
  const status = escapeHtml(row.status);
  let pct = "";
  if (typeof row.progress === "number") {
    const percent = `${Math.round(row.progress * 100)}%`;
    pct = ` <span class="subtask-pct">${escapeHtml(percent)}</span>`;
  }
  return `<li class="subtask-row" data-subtask-id="${id}"><span class="subtask-id">${id}</span><span class="subtask-status">${status}</span>${pct}</li>`;
}

export interface EmptyStateInput {
  sub: "no-transcript" | "empty-session" | "disconnected" | "permission-denied";
  socketPath?: string;
}

export function renderEmptyState(inp: EmptyStateInput): string {
  if (inp.sub === "no-transcript") {
    return `<div class="empty-state empty-no-transcript">
<h3>Nothing yet.</h3>
<p>Type a question below and press <kbd>Cmd/Ctrl+Enter</kbd> to ask Nimbus.</p>
</div>`;
  }
  if (inp.sub === "empty-session") {
    // Gateway 12.7.4 lists a chat's session but returns its transcript with no
    // turns, so a resumed session must not look like a fresh one.
    return `<div class="empty-state empty-session">
<h3>No messages to show.</h3>
<p>The Gateway returned no messages for this session. Ask below to carry on in it.</p>
</div>`;
  }
  if (inp.sub === "disconnected") {
    const path =
      inp.socketPath !== undefined && inp.socketPath.length > 0
        ? `<p class="muted">Socket: <code>${escapeHtml(inp.socketPath)}</code></p>`
        : "";
    return `<div class="empty-state empty-disconnected">
<h3>Gateway not connected.</h3>
<p>Start the Nimbus Gateway, then click <button class="link-btn" data-action="startGateway">Start Gateway</button> or wait for auto-reconnect.</p>
${path}
</div>`;
  }
  const path =
    inp.socketPath !== undefined && inp.socketPath.length > 0
      ? `<p class="muted">Socket: <code>${escapeHtml(inp.socketPath)}</code></p>`
      : "";
  return `<div class="empty-state empty-permission-denied">
<h3>Permission denied accessing the Gateway socket.</h3>
<p>Check the socket file permissions, or override <code>nimbus.socketPath</code> in settings.</p>
${path}
<p><button class="link-btn" data-action="openLogs">Open Nimbus logs</button></p>
</div>`;
}

export interface ChipView {
  id: string;
  label: string;
  detail: string;
  state: "sent" | "clamped" | "refused";
  chars: number;
}

function renderChipLi(id: string, c: Omit<ChipView, "id">): string {
  // `c.state` is a TS union literal and `c.chars` a number, so neither can
  // legitimately carry markup — but the host->webview listener only checks
  // `typeof data.type === "string"` before this data reaches here, with no
  // deeper runtime validation of a posted message's shape. Escape both for
  // consistency with every other interpolation in this function rather than
  // resting on a type guarantee the listener doesn't actually enforce.
  const state = escapeHtml(c.state);
  const chars = escapeHtml(String(c.chars));
  const count = c.state === "refused" ? "" : `<span class="chip-count">${chars}</span>`;
  const detail =
    c.detail.length > 0 ? `<span class="chip-detail">${escapeHtml(c.detail)}</span>` : "";
  const chipId = escapeHtml(id);
  return `<li class="chip chip-${state}" data-id="${chipId}">
<span class="chip-label">${escapeHtml(c.label)}</span>${detail}${count}
<button class="chip-remove" data-id="${chipId}" title="Remove">×</button></li>`;
}

// Renders exactly what the host resolved. This module never reads a file,
// never counts characters itself, and never infers a state — the composer is
// this surface's pre-flight preview, and a preview that computes its own
// numbers is not a preview of anything.
export function renderChips(
  chips: readonly ChipView[],
  totalChars: number,
  provisional: boolean,
): string {
  if (chips.length === 0) return "";
  const items = chips.map((c) => renderChipLi(c.id, c)).join("");
  const suffix = provisional ? " estimated" : "";
  // Sanitised as well as escaped, and both on purpose. Every interpolation in
  // renderChipLi already goes through escapeHtml, but that is a hand-rolled
  // sanitiser: a future edit adding one unescaped `${}` would reopen an XSS
  // sink, and a chip label is a file path, which a repository controls. This
  // is the same DOMPurify pass renderMarkdown already applies before its HTML
  // reaches innerHTML — CodeQL flagged the chip sink precisely because it was
  // the one string in this file that skipped it.
  return DOMPurify.sanitize(`<ul class="chips">${items}</ul>
<div class="chip-total">${escapeHtml(String(totalChars))} chars attached${suffix}</div>`);
}

export interface TurnChipView {
  label: string;
  detail: string;
  state: "sent" | "clamped" | "refused";
  chars: number;
}

// A sent turn's attachment record is history, not a control: the same chip
// markup as the composer (so `.turn-chips .chip-remove` can hide the button
// via CSS), but no total line — the host never posts a total for a turn
// record, and this module computes nothing it wasn't handed.
export function renderTurnChips(chips: readonly TurnChipView[]): string {
  if (chips.length === 0) return "";
  const items = chips.map((c, i) => renderChipLi(`t${i}`, c)).join("");
  // Same reasoning as renderChips: this string also reaches innerHTML, and it
  // carries the same repository-controlled labels.
  return DOMPurify.sanitize(`<ul class="chips turn-chips">${items}</ul>`);
}

/**
 * The selectable rows in the order the dropdown shows them: files, then index
 * items. main.ts walks this same order for ↑/↓ and accept, so the highlighted
 * index always names the row on screen.
 */
export function orderMentionItems(items: readonly MentionItem[]): MentionItem[] {
  return [...items.filter((i) => i.kind === "file"), ...items.filter((i) => i.kind === "index")];
}

function mentionOption(item: MentionItem, n: number, activeIndex: number): string {
  const glyph = item.kind === "file" ? "\u25A4" : "\u2315";
  const desc =
    item.description.length > 0
      ? `<span class="mention-desc">${escapeHtml(item.description)}</span>`
      : "";
  const selected = n === activeIndex ? "true" : "false";
  return `<li role="option" id="mention-opt-${n}" class="mention-row mention-${escapeHtml(item.kind)}" data-key="${escapeHtml(item.key)}" aria-selected="${selected}"><span class="mention-glyph" aria-hidden="true">${glyph}</span><span class="mention-label">${escapeHtml(item.label)}</span>${desc}</li>`;
}

function inertRow(text: string): string {
  return `<li class="mention-row mention-inert" aria-disabled="true">${escapeHtml(text)}</li>`;
}

// The @-mention dropdown. Labels are repository-controlled paths and index
// names, so the same escape-then-sanitise pass as renderChips.
export function renderMentionList(
  items: readonly MentionItem[],
  indexState: IndexState,
  activeIndex: number,
): string {
  const ordered = orderMentionItems(items);
  const files = ordered.filter((i) => i.kind === "file");
  const index = ordered.filter((i) => i.kind === "index");
  const rows: string[] = files.map((item, n) => mentionOption(item, n, activeIndex));
  if (index.length > 0 || indexState === "unavailable") {
    rows.push('<li role="presentation" class="mention-sep">from index</li>');
  }
  index.forEach((item, i) => {
    rows.push(mentionOption(item, files.length + i, activeIndex));
  });
  if (indexState === "unavailable") rows.push(inertRow("Index unavailable"));
  if (items.length === 0 && indexState !== "unavailable") rows.push(inertRow("No matches"));
  return DOMPurify.sanitize(
    `<ul role="listbox" id="mention-list" class="mention-list" aria-label="Attach">${rows.join("")}</ul>`,
  );
}

// The suggested chip: the active file, offered but not attached. No path
// travels back on click — the host attaches what it showed, by generation.
export function renderSuggestion(chip: { label: string } | undefined): string {
  if (chip === undefined) return "";
  return DOMPurify.sanitize(
    `<button type="button" class="chip-suggest" title="Attach this file">+ ${escapeHtml(chip.label)}</button>`,
  );
}

function formatTimestamp(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}
