import { describe, expect, test } from "vitest";

import { commands, contributes, palette } from "./helpers/manifest.js";

const ID = "nimbus.showCostFor";

describe("extension manifest: cost of a service", () => {
  test("Show Cost of a Service… is contributed", () => {
    const entry = commands.find((c) => c.command === ID);
    expect(entry?.title).toBe("Show Cost of a Service…");
    expect(entry?.category).toBe("Nimbus");
  });

  // It prompts for its target, so it stays in the palette with no `when` at all.
  test("it has no commandPalette entry hiding or gating it", () => {
    expect(palette.find((e) => e.command === ID)).toBeUndefined();
  });

  test("it carries no *Focus clause in any menu", () => {
    for (const [, entries] of Object.entries(contributes.menus ?? {})) {
      for (const e of entries ?? []) {
        if (e.command === ID) expect(e.when ?? "").not.toMatch(/Focus/);
      }
    }
  });
});
