import { describe, expect, it } from "vitest";
import { contributes } from "./helpers/manifest.js";

describe("manifest: standing approvals", () => {
  const ids = (contributes.commands ?? []).map((c) => c.command);
  const palette = (contributes.menus?.commandPalette ?? []) as Array<{
    command: string;
    when?: string;
  }>;

  it("contributes both commands", () => {
    expect(ids).toContain("nimbus.showStandingApprovals");
    expect(ids).toContain("nimbus.showStandingApproval");
  });

  it("hides only the row's command from the palette", () => {
    expect(palette.find((p) => p.command === "nimbus.showStandingApproval")?.when).toBe("false");
    expect(palette.find((p) => p.command === "nimbus.showStandingApprovals")?.when).not.toBe(
      "false",
    );
  });
});
