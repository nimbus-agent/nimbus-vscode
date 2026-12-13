import { describe, expect, test } from "vitest";

import { commands, editorContext, palette } from "./helpers/manifest.js";

describe("extension manifest: Open Referenced Item", () => {
  test("nimbus.openReference is contributed under the Nimbus category", () => {
    const entry = commands.find((c) => c.command === "nimbus.openReference");
    expect(entry?.title).toBe("Open Referenced Item");
    expect(entry?.category).toBe("Nimbus");
  });

  test("shows in the palette whenever an editor is open", () => {
    const entry = palette.find((e) => e.command === "nimbus.openReference");
    expect(entry?.when).toBe("editorIsOpen");
  });

  test("sits in the editor context menu's Nimbus group", () => {
    const entry = editorContext.find((e) => e.command === "nimbus.openReference");
    expect(entry?.group?.startsWith("nimbus@")).toBe(true);
  });
});
