import { describe, expect, test } from "vitest";
import { createConnectorRevealer } from "../../src/connectors/reveal.js";
import type { SidebarItem } from "../../src/sidebar/tree-view.js";

describe("revealing a connector", () => {
  const row: SidebarItem = { id: "connector:github", label: "github" };
  const make = (found: SidebarItem | undefined) => {
    const calls: string[] = [];
    const reveal = createConnectorRevealer({
      executeCommand: async (id) => {
        calls.push(`cmd ${id}`);
      },
      rowFor: async () => found,
      reveal: async (item, opts) => {
        calls.push(`reveal ${item.id} ${JSON.stringify(opts)}`);
      },
    });
    return { reveal, calls };
  };

  test("focuses the view, then reveals and selects the connector's row", async () => {
    const { reveal, calls } = make(row);
    await reveal("github");
    expect(calls).toEqual([
      "cmd nimbus.connectorsView.focus",
      'reveal connector:github {"select":true,"focus":true}',
    ]);
  });

  test("a connector the view does not show leaves the view focused only", async () => {
    const { reveal, calls } = make(undefined);
    await reveal("gone");
    expect(calls).toEqual(["cmd nimbus.connectorsView.focus"]);
  });
});
