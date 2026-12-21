import { describe, expect, it } from "vitest";
import { contributes } from "./helpers/manifest.js";

describe("manifest: browsing extensions", () => {
  it("both commands, titled and in the palette", () => {
    const commands = contributes.commands ?? [];
    const palette = (contributes.menus?.commandPalette ?? []) as Array<{
      command: string;
      when?: string;
    }>;
    expect(commands.find((c) => c.command === "nimbus.searchExtensions")?.title).toBe(
      "Search Nimbus Extensions…",
    );
    expect(commands.find((c) => c.command === "nimbus.showExtensionRegistries")?.title).toBe(
      "Show Extension Registries",
    );
    for (const id of ["nimbus.searchExtensions", "nimbus.showExtensionRegistries"]) {
      expect(palette.find((p) => p.command === id)?.when).not.toBe("false");
    }
  });
});
