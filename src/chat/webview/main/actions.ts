// The buttons the panel renders: approve or reject, remove a chip, accept the
// suggestion, and the empty state's actions.

import type { ExtensionToWebview } from "../../chat-protocol.js";
import { renderSuggestion } from "../render.js";
import type { Post, Refs } from "./refs.js";

// The generation of the suggestion on screen; undefined when none is shown.
let suggestionGen: number | undefined;

function handleSuggestionClick(target: HTMLElement, post: Post): boolean {
  const chip = target.closest<HTMLButtonElement>("button.chip-suggest");
  if (chip === null) return false;
  if (suggestionGen !== undefined) {
    post({ type: "acceptSuggestion", gen: suggestionGen });
  }
  return true;
}

function mkStub(text: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "hitl-stub";
  el.textContent = text;
  return el;
}

function handleHitlButtonClick(target: HTMLElement, post: Post): boolean {
  const decisionBtn = target.closest<HTMLButtonElement>("button.hitl-btn[data-decision]");
  if (decisionBtn === null) return false;
  const requestId = decisionBtn.dataset["requestId"];
  const decision = decisionBtn.dataset["decision"];
  if (typeof requestId !== "string") return true;
  if (decision !== "approve" && decision !== "reject") return true;
  post({ type: "hitlResponse", requestId, decision });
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
function handleChipRemoveClick(target: HTMLElement, post: Post): boolean {
  const removeBtn = target.closest<HTMLButtonElement>("button.chip-remove");
  if (removeBtn === null) return false;
  const id = removeBtn.dataset["id"];
  if (typeof id !== "string") return true;
  post({ type: "detachContext", id });
  return true;
}

function handleEmptyStateActionClick(target: HTMLElement, post: Post): void {
  const btn = target.closest<HTMLButtonElement>("button[data-action]");
  if (btn === null) return;
  const action = btn.dataset["action"];
  if (action === "openLogs") {
    post({ type: "openLogs" });
  } else if (action === "startGateway") {
    post({ type: "startGateway" });
  }
}

export function showSuggestion(
  r: Refs,
  msg: Extract<ExtensionToWebview, { type: "suggestion" }>,
): void {
  r.suggestMount.innerHTML = renderSuggestion(msg.chip);
  suggestionGen = msg.chip === undefined ? undefined : msg.gen;
}

/** Every button the host renders into the panel, by delegation. */
export function handleClick(target: HTMLElement, post: Post): void {
  if (handleHitlButtonClick(target, post)) return;
  if (handleChipRemoveClick(target, post)) return;
  if (handleSuggestionClick(target, post)) return;
  handleEmptyStateActionClick(target, post);
}
