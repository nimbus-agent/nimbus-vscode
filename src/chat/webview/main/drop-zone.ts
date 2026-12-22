// Dropping files onto the composer: the hover state and the URIs sent on.

import { parseDroppedUris } from "../../drop.js";
import type { Post, Refs } from "./refs.js";

// Drag-depth counter: dragleave fires on every child crossed, so the hover
// state is on while the count is positive.
let dragDepth = 0;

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

function handleDrop(r: Refs, e: DragEvent, post: Post): void {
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
  if (uris.length > 0) post({ type: "dropFiles", uris });
}

/** Files dragged onto the composer's footer. */
export function wireDropZone(r: Refs, post: Post): void {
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
  r.footer.addEventListener("drop", (e) => handleDrop(r, e, post));
}
