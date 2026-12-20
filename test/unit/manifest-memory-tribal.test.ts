import { describe, expect, it } from "vitest";
import { contributes } from "./helpers/manifest.js";

describe("manifest: memory and tribal knowledge", () => {
  const commands = contributes.commands ?? [];
  const palette = (contributes.menus?.commandPalette ?? []) as Array<{
    command: string;
    when?: string;
  }>;
  const title = (contributes.menus?.["view/title"] ?? []) as Array<{
    command: string;
    when?: string;
    group?: string;
  }>;

  it("both commands, titled and in the palette", () => {
    expect(commands.find((c) => c.command === "nimbus.showMemory")?.title).toBe(
      "Show What Nimbus Remembers",
    );
    expect(commands.find((c) => c.command === "nimbus.showTribal")?.title).toBe(
      "Show Repeated Questions…",
    );
    for (const id of ["nimbus.showMemory", "nimbus.showTribal"]) {
      expect(palette.find((p) => p.command === id)?.when).not.toBe("false");
    }
  });

  it("memory in the Sessions view's overflow, ungated; tribal not there", () => {
    const m = title.find((t) => t.command === "nimbus.showMemory");
    expect(m?.when).toBe("view == nimbus.sessionsView");
    expect(m?.group).toBe("0_memory");
    expect(title.find((t) => t.command === "nimbus.showTribal")).toBeUndefined();
  });
});
