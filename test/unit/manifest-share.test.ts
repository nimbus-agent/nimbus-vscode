import { describe, expect, it } from "vitest";
import { contributes, manifest } from "./helpers/manifest.js";

type MenuItem = { command: string; when?: string; group?: string };
const menus = (manifest as { contributes: { menus: Record<string, MenuItem[] | undefined> } })
  .contributes.menus;
const menu = (k: string): MenuItem[] => menus[k] ?? [];

describe("manifest: signed shares", () => {
  const ids = [
    "nimbus.shareSession",
    "nimbus.showShares",
    "nimbus.showShareInbox",
    "nimbus.verifyShareFile",
  ];

  it("four commands, titled, palette-visible", () => {
    const titles = Object.fromEntries(
      (contributes.commands ?? []).map((c) => [c.command, c.title]),
    );
    expect(ids.map((id) => titles[id])).toEqual([
      "Share Session…",
      "Show My Shares",
      "Show Shares Received",
      "Verify a Share File",
    ]);
    for (const id of ids)
      expect(menu("commandPalette").find((p) => p.command === id)?.when).not.toBe("false");
  });

  it("the Sessions row and title menus", () => {
    expect(menu("view/item/context").find((m) => m.command === "nimbus.shareSession")?.when).toBe(
      "view == nimbus.sessionsView && viewItem =~ /^nimbusSession/",
    );
    for (const id of ["nimbus.showShares", "nimbus.showShareInbox"]) {
      const m = menu("view/title").find((x) => x.command === id);
      expect(m?.when).toBe("view == nimbus.sessionsView");
      expect(m?.group).toBe("0_memory");
    }
  });

  it("verify on JSON and YAML files", () => {
    const when = "resourceScheme == file && resourceExtname =~ /^\\.(json|ya?ml)$/";
    expect(menu("explorer/context").find((m) => m.command === "nimbus.verifyShareFile")?.when).toBe(
      when,
    );
    expect(menu("editor/context").find((m) => m.command === "nimbus.verifyShareFile")?.when).toBe(
      when,
    );
  });

  it("Restricted Mode's description names Share Session", () => {
    const caps = (manifest as { capabilities?: { untrustedWorkspaces?: { description?: string } } })
      .capabilities;
    expect(caps?.untrustedWorkspaces?.description).toContain("Share Session");
  });
});
