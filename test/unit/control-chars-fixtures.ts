import { expect } from "vitest";

// Text from another service must not be able to reorder or hide what a tab shows:
// a right-to-left override and a C1 control are fed in, and neither may come out.

export const RLO = String.fromCodePoint(0x202e);
export const C1 = String.fromCodePoint(0x85);
export const dirty = (s: string): string => `${s}${RLO}${C1}`;
export const BAD = new RegExp(`[${RLO}${C1}]`);

export function expectClean(out: string | undefined, kept: string): void {
  expect(out).toContain(kept);
  expect(out).not.toMatch(BAD);
}

export const NOW = Date.parse("2026-12-20T12:00:00Z");
