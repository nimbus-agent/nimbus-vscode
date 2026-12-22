// Reading a brief's fields without trusting their shape: an odd value reads as
// absent, so a renderer prints less rather than throwing.

export type Rec = Record<string, unknown>;

export const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);
export const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
/** A count as text; a missing or non-numeric one is unknown, never zero. */
export const count = (v: unknown): string => {
  const n = num(v);
  return n === null ? "unknown" : String(n);
};
export const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
