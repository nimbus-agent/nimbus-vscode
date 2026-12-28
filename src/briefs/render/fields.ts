// Reading a brief's fields without trusting their shape: an odd value reads as
// absent, so a renderer prints less rather than throwing.

import { proseLine } from "../../markdown-text.js";
import { isRec, type Rec } from "../../record.js";

export const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);
export const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
/** A count as text; a missing or non-numeric one is unknown, never zero. */
export const count = (v: unknown): string => {
  const n = num(v);
  return n === null ? "unknown" : String(n);
};
/** A string as one escaped line of at most `max` characters; anything else is "". */
export const prose = (v: unknown, max = 500): string =>
  typeof v === "string" ? proseLine(v, max) : "";
export const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
