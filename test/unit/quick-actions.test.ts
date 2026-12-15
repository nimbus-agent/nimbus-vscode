import { describe, expect, test, vi } from "vitest";

import { createQuickActions } from "../../src/sidebar/quick-actions.js";
import type { CommandsApi, QuickPickItemLike, WindowApi } from "../../src/vscode-shim.js";

type Picked = (QuickPickItemLike & { command: string }) | undefined;

function makeDeps(
  pick: Picked,
  codeLensEnabled = true,
  approvalsNotify = true,
): {
  menu: ReturnType<typeof createQuickActions>;
  executed: string[];
  shownItems: ReadonlyArray<QuickPickItemLike & { command: string }>[];
} {
  const executed: string[] = [];
  const shownItems: ReadonlyArray<QuickPickItemLike & { command: string }>[] = [];
  const window = {
    showQuickPick: vi.fn(async (items: readonly (QuickPickItemLike & { command: string })[]) => {
      shownItems.push(items);
      return pick;
    }),
  } as unknown as WindowApi;
  const commands: CommandsApi = {
    executeCommand: vi.fn(async (id: string) => {
      executed.push(id);
      return undefined;
    }),
    registerCommand: () => ({ dispose: () => undefined }),
  };
  return {
    menu: createQuickActions({
      window,
      commands,
      codeLensEnabled: () => codeLensEnabled,
      approvalsNotify: () => approvalsNotify,
    }),
    executed,
    shownItems,
  };
}

describe("createQuickActions", () => {
  test("offers exactly the seven actions", async () => {
    const d = makeDeps(undefined);
    await d.menu.show();
    const commandsOffered = d.shownItems[0]?.map((i) => i.command);
    expect(commandsOffered).toEqual([
      "nimbus.ask",
      "nimbus.search",
      "nimbus.reconnect",
      "nimbus.openLogs",
      "nimbus.toggleCodeLens",
      "nimbus.showApprovals",
      "nimbus.toggleApprovalNotifications",
    ]);
  });

  test("while the lenses show, the toggle offers to hide them", async () => {
    const d = makeDeps(undefined, true);
    await d.menu.show();
    expect(d.shownItems[0]?.[4]?.label).toBe("$(eye-closed) Hide Ask Nimbus lenses");
  });

  test("while the lenses are hidden, the toggle offers to show them", async () => {
    const d = makeDeps(undefined, false);
    await d.menu.show();
    const entry = d.shownItems[0]?.[4];
    expect(entry?.label).toBe("$(eye) Show Ask Nimbus lenses");
    expect(entry?.command).toBe("nimbus.toggleCodeLens");
  });

  test("executes the picked action's command", async () => {
    const d = makeDeps({ label: "$(sync) Reconnect", command: "nimbus.reconnect" });
    await d.menu.show();
    expect(d.executed).toEqual(["nimbus.reconnect"]);
  });

  test("dismissing the menu runs nothing", async () => {
    const d = makeDeps(undefined);
    await d.menu.show();
    expect(d.executed).toEqual([]);
  });

  test("offers the waiting approvals", async () => {
    const d = makeDeps(undefined);
    await d.menu.show();
    expect(d.shownItems[0]?.[5]?.label).toBe("$(inbox) Show waiting approvals");
  });

  test("while approval notifications are on, the toggle offers to turn them off", async () => {
    const d = makeDeps(undefined, true, true);
    await d.menu.show();
    expect(d.shownItems[0]?.[6]?.label).toBe("$(bell-slash) Turn off approval notifications");
  });

  test("while approval notifications are off, the toggle offers to turn them on", async () => {
    const d = makeDeps(undefined, true, false);
    await d.menu.show();
    const entry = d.shownItems[0]?.[6];
    expect(entry?.label).toBe("$(bell) Turn on approval notifications");
    expect(entry?.command).toBe("nimbus.toggleApprovalNotifications");
  });
});
