// Reading a value from JSON, a file or another program, before its shape is known.

export type Rec = Record<string, unknown>;

/** True for an object with named fields: not null, and not an array. */
export const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);
