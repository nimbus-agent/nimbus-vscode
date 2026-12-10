import { escapeHtml } from "../../html-escape.js";
import type { Offer } from "../offers.js";
import type { WireSignalRow, WireSignalSection } from "../row-actions.js";

// Pure HTML-string rendering for the context panel.
//
// escapeHtml comes from the dependency-free src/html-escape.ts, never from the
// chat webview's render module: that module pulls in marked and DOMPurify,
// ~20 KB of markdown machinery this panel has no use for, and both bundles ship
// in the .vsix.
//
// No icons are rendered. SignalRow.iconId and Offer.iconId still name a real
// codicon — the sidebar tree views draw the same ids as ThemeIcons — but a
// webview has no codicon font unless the extension ships one, and this one does
// not. Emitting `<span class="codicon codicon-…">` here produced an empty inline
// element and a stray flex gap before every label. The ids stay in the data
// model for whichever PR ships the font.

// The shared escaping, re-exported as part of this renderer's surface.
export { escapeHtml };

// Shown when nimbus.context.enabled is false. The view deliberately stays in
// the sidebar when the setting is off, so it has to say why it is empty —
// a blank panel reads as a broken one.
//
// `.empty` and nothing else: that class already exists in styles.css and is
// what every other empty state in this panel uses, so this inherits the panel's
// theming for free. No <code> element — styles.css has no rule for one, so it
// would render in a browser-default font matching nothing else here.
export const DISABLED_NOTICE = `<p class="empty">Context panel is off — turn on nimbus.context.enabled to use it.</p>`;

// An offer's command and its arguments ride in data attributes, read back by
// main.ts on click: the CSP allows no inline handler. A row carries only its
// slot key (data-key); what the key does stays on the host.
function commandAttrs(command: string, args: readonly unknown[] | undefined): string {
  const argsAttr = args === undefined ? "" : ` data-args="${escapeHtml(JSON.stringify(args))}"`;
  return `data-command="${escapeHtml(command)}"${argsAttr}`;
}

function renderRow(row: WireSignalRow): string {
  const sub =
    row.detail === undefined ? "" : `<span class="detail">${escapeHtml(row.detail)}</span>`;
  const body = `<span class="label">${escapeHtml(row.label)}</span>${sub}`;
  if (row.actionKey === undefined) return `<li class="row">${body}</li>`;
  // A real <button>: reachable by Tab, announced as actionable, and run by
  // Enter or Space with no key handling of our own.
  return `<li class="row"><button class="row-action" data-key="${escapeHtml(row.actionKey)}">${body}</button></li>`;
}

// What a section with no rows says instead. A section still loading says so
// rather than claiming emptiness it has not established yet; one that has
// finished falls back to its own wording, then to the generic line.
function emptyTextOf(section: WireSignalSection): string {
  if (section.loading === true) return "Loading…";
  return section.empty ?? "Nothing to show.";
}

function renderSectionBody(section: WireSignalSection): string {
  if (section.rows.length > 0) {
    const rows = section.rows.map((r) => renderRow(r)).join("");
    return `<ul class="rows">${rows}</ul>`;
  }
  return `<p class="empty">${escapeHtml(emptyTextOf(section))}</p>`;
}

export function renderSections(sections: readonly WireSignalSection[]): string {
  return (
    sections
      // A suppressed section with nothing to say renders nothing — not a heading
      // over an empty state. Filtered here rather than in the controller so the
      // rule is one pure line with no state behind it.
      .filter((section) => !(section.suppressWhenEmpty === true && section.rows.length === 0))
      .map((section) => {
        const heading = escapeHtml(section.title);
        const body = renderSectionBody(section);
        return `<section class="signal" data-signal="${escapeHtml(section.id)}"><h2>${heading}</h2>${body}</section>`;
      })
      .join("")
  );
}

export function renderOffers(offers: readonly Offer[]): string {
  if (offers.length === 0) {
    return `<section class="offers"><p class="empty">Open a file to see the briefs that fit it.</p></section>`;
  }
  const buttons = offers
    .map((offer) => {
      return `<button class="offer" ${commandAttrs(offer.command, offer.args)}>${escapeHtml(offer.label)}</button>`;
    })
    .join("");
  return `<section class="offers"><h2>Ask about this</h2>${buttons}</section>`;
}

/**
 * The informational half of the panel: the unsaved-edits banner and the signal
 * sections. Rendered separately from the offers because the two go into
 * different mounts — see main.ts, and the shell in real-context-view.ts.
 */
export function renderSignals(input: {
  sections: readonly WireSignalSection[];
  isDirty: boolean;
}): string {
  const dirty = input.isDirty
    ? `<p class="dirty">Unsaved edits — history may not line up with what is on screen.</p>`
    : "";
  return `${dirty}${renderSections(input.sections)}`;
}
