import { describe, expect, test } from "vitest";

import { commands, contributes, palette } from "./helpers/manifest.js";

const IDS = {
  "nimbus.scanSecrets": "Scan the Index for Secrets…",
  "nimbus.goToSecretFinding": "Go to Secret Finding…",
} as const;

describe("extension manifest: the index secret scan", () => {
  test.each(Object.entries(IDS))("%s is contributed as %s", (id, title) => {
    const entry = commands.find((c) => c.command === id);
    expect(entry?.title).toBe(title);
    expect(entry?.category).toBe("Nimbus");
  });

  // Each finds its own target or prompts, so both stay in the palette.
  test.each(Object.keys(IDS))("%s is palette-visible, with no *Focus clause", (id) => {
    const entry = palette.find((e) => e.command === id);
    expect(entry === undefined || (entry.when !== "false" && !/Focus/.test(entry.when ?? ""))).toBe(
      true,
    );
  });

  test.each(Object.keys(IDS))("%s appears in no menu but the palette", (id) => {
    const menus = Object.entries(contributes.menus ?? {}).filter(([k]) => k !== "commandPalette");
    for (const [, entries] of menus) {
      expect((entries ?? []).some((e) => e.command === id)).toBe(false);
    }
  });
});
