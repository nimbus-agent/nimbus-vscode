import { describe, expect, it } from "vitest";
import { manifest } from "./helpers/manifest.js";

type MenuItem = { command: string; when?: string; group?: string };
const m = manifest as {
  contributes: {
    commands: { command: string; title: string; icon?: string }[];
    menus: Record<string, MenuItem[] | undefined>;
  };
  capabilities: { untrustedWorkspaces: { description: string } };
};
const menu = (k: string): MenuItem[] => m.contributes.menus[k] ?? [];
const ROW = "view == nimbus.workflowsView && viewItem == nimbus.workflow";

describe("manifest: workflow authoring", () => {
  it("three commands, titled, palette-visible", () => {
    const titles = Object.fromEntries(m.contributes.commands.map((c) => [c.command, c.title]));
    expect(titles["nimbus.openWorkflowAsJson"]).toBe("Open Workflow as JSON…");
    expect(titles["nimbus.saveWorkflowFromEditor"]).toBe("Save Workflow from This Editor");
    expect(titles["nimbus.deleteWorkflow"]).toBe("Delete Workflow…");
    const palette = menu("commandPalette");
    expect(palette.find((p) => p.command === "nimbus.saveWorkflowFromEditor")?.when).toBe(
      "editorIsOpen",
    );
    for (const id of ["nimbus.openWorkflowAsJson", "nimbus.deleteWorkflow"]) {
      expect(palette.find((p) => p.command === id)?.when).not.toBe("false");
    }
  });

  it("row menus, the untitled-JSON title button, no editor context", () => {
    expect(
      menu("view/item/context").find((x) => x.command === "nimbus.openWorkflowAsJson"),
    ).toEqual({
      command: "nimbus.openWorkflowAsJson",
      when: ROW,
      group: "7_author@1",
    });
    expect(menu("view/item/context").find((x) => x.command === "nimbus.deleteWorkflow")).toEqual({
      command: "nimbus.deleteWorkflow",
      when: ROW,
      group: "7_author@2",
    });
    expect(menu("editor/title").find((x) => x.command === "nimbus.saveWorkflowFromEditor")).toEqual(
      {
        command: "nimbus.saveWorkflowFromEditor",
        when: "resourceScheme == untitled && resourceLangId == json",
        group: "navigation",
      },
    );
    expect(
      m.contributes.commands.find((c) => c.command === "nimbus.saveWorkflowFromEditor")?.icon,
    ).toBe("$(cloud-upload)");
    expect(
      menu("editor/context").find((x) => x.command === "nimbus.saveWorkflowFromEditor"),
    ).toBeUndefined();
  });

  it("Restricted Mode's description says saving is limited to untitled documents", () => {
    expect(m.capabilities.untrustedWorkspaces.description).toContain(
      "Save Workflow from This Editor",
    );
  });
});
