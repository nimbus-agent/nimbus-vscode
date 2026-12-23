import { describe, expect, test } from "vitest";

import { commands, contributes, palette } from "./helpers/manifest.js";

const ID = "nimbus.showPackageHistory";

describe("extension manifest: package history", () => {
  test("Show Package History… is contributed and stays in the palette, since it asks for its package", () => {
    const entry = commands.find((c) => c.command === ID);
    expect(entry?.title).toBe("Show Package History…");
    expect(entry?.category).toBe("Nimbus");
    expect(palette.find((e) => e.command === ID)).toBeUndefined();
  });

  test("the editor menu offers it only in a package.json", () => {
    const entries = (contributes.menus?.["editor/context"] ?? []).filter((e) => e.command === ID);
    expect(entries.map((e) => e.when)).toEqual([
      "editorTextFocus && resourceFilename == package.json",
    ]);
  });
});
