import { describe, expect, test } from "vitest";

import { commands, contributes, itemContext, palette } from "./helpers/manifest.js";

// The morning briefing, the tour and Show Person (Phase 8, PR 2).
const IDS = {
  "nimbus.showBriefing": "Show Morning Briefing",
  "nimbus.showEarlierBriefings": "Show Earlier Briefings…",
  "nimbus.showTour": "Show a Tour…",
  "nimbus.showPerson": "Show Person",
} as const;

const REVIEWER_WHEN = "view == nimbus.branchView && viewItem == nimbus.branch.reviewer";

describe("extension manifest: briefing, tour and people", () => {
  test.each(Object.entries(IDS))("%s is contributed as %s", (id, title) => {
    const entry = commands.find((c) => c.command === id);
    expect(entry?.title).toBe(title);
    expect(entry?.category).toBe("Nimbus");
  });

  // Each reads or prompts for its target (Show Person falls back to a pick), so
  // it stays in the palette with no `when` at all.
  test.each(Object.keys(IDS))("%s has no commandPalette entry hiding or gating it", (id) => {
    expect(palette.find((e) => e.command === id)).toBeUndefined();
  });

  test.each(Object.keys(IDS))("%s carries no *Focus clause in any menu", (id) => {
    for (const [, entries] of Object.entries(contributes.menus ?? {})) {
      for (const e of entries ?? []) {
        if (e.command === id) expect(e.when ?? "").not.toMatch(/Focus/);
      }
    }
  });

  test("Show Person is on a Your branch reviewer row, and on nothing else", () => {
    const entries = itemContext.filter((e) => e.command === "nimbus.showPerson");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.when).toBe(REVIEWER_WHEN);
  });

  test("the other three are on no row", () => {
    for (const id of ["nimbus.showBriefing", "nimbus.showEarlierBriefings", "nimbus.showTour"]) {
      expect(itemContext.find((e) => e.command === id)).toBeUndefined();
    }
  });
});
