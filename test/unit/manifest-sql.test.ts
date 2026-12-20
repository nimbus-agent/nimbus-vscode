import { describe, expect, it } from "vitest";
import { manifest } from "./helpers/manifest.js";

const m = manifest as {
  contributes: {
    commands: { command: string; title: string }[];
    menus: Record<string, { command: string; when?: string; group?: string }[] | undefined>;
  };
  capabilities: { untrustedWorkspaces: { description: string } };
};

describe("manifest: raw SQL panel", () => {
  it("the command, its editor menu, the Restricted Mode sentence", () => {
    expect(m.contributes.commands.find((c) => c.command === "nimbus.runIndexSql")?.title).toBe(
      "Run SQL on the Local Index…",
    );
    expect(
      m.contributes.menus["editor/context"]?.find((x) => x.command === "nimbus.runIndexSql"),
    ).toEqual({
      command: "nimbus.runIndexSql",
      when: "editorTextFocus && editorLangId == sql",
      group: "nimbus@14",
    });
    expect(
      m.contributes.menus["commandPalette"]?.find((x) => x.command === "nimbus.runIndexSql")?.when,
    ).not.toBe("false");
    expect(m.capabilities.untrustedWorkspaces.description).toContain("Run SQL on the Local Index");
  });
});
