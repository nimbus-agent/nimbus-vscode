import { describe, expect, it } from "vitest";
import { manifest } from "./helpers/manifest.js";

const m = manifest as {
  contributes: {
    commands: { command: string; title: string; icon?: string }[];
    menus: Record<string, { command: string; when?: string; group?: string }[] | undefined>;
  };
  capabilities: {
    untrustedWorkspaces: { restrictedConfigurations: string[]; description: string };
  };
};

describe("manifest: compare agents", () => {
  it("the command, its icon and the Agents view title button", () => {
    const c = m.contributes.commands.find((x) => x.command === "nimbus.compareAgents");
    expect(c?.title).toBe("Compare Agents…");
    expect(c?.icon).toBe("$(split-horizontal)");
    expect(
      m.contributes.menus["view/title"]?.find((x) => x.command === "nimbus.compareAgents"),
    ).toEqual({
      command: "nimbus.compareAgents",
      when: "view == nimbus.agentsView",
      group: "navigation",
    });
    expect(
      m.contributes.menus["commandPalette"]?.find((x) => x.command === "nimbus.compareAgents")
        ?.when,
    ).not.toBe("false");
  });

  it("a workspace cannot set the agents in Restricted Mode", () => {
    expect(m.capabilities.untrustedWorkspaces.restrictedConfigurations).toContain("nimbus.agents");
    expect(m.capabilities.untrustedWorkspaces.description).toContain("nimbus.agents");
  });
});
