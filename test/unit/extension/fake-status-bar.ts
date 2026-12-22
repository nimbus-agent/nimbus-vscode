// The status-bar items activation creates, one handle per priority.
import type { StatusBarItemHandle } from "../../../src/vscode-shim.js";

export function makeFakeStatusBar(): {
  /** Every createStatusBarItem call, in order. */
  statusBarCreated: Array<{ alignment: 1 | 2; priority: number }>;
  /** The handle for a priority, the same one each time. */
  statusItemAt: (priority: number) => StatusBarItemHandle;
  createStatusBarItem: (alignment: 1 | 2, priority: number) => StatusBarItemHandle;
} {
  // One handle per priority, so each status-bar surface is asserted on its own:
  // 100 the connection item, 99 the egress badge, 98 the build, 97 on call.
  const statusItems = new Map<number, StatusBarItemHandle>();
  const statusBarCreated: Array<{ alignment: 1 | 2; priority: number }> = [];
  const statusItemAt = (priority: number): StatusBarItemHandle => {
    let item = statusItems.get(priority);
    if (item === undefined) {
      item = {
        text: "",
        tooltip: undefined,
        command: undefined,
        backgroundColor: undefined,
        show: () => undefined,
        hide: () => undefined,
        dispose: () => undefined,
      };
      statusItems.set(priority, item);
    }
    return item;
  };
  return {
    statusBarCreated,
    statusItemAt,
    createStatusBarItem: (alignment, priority) => {
      statusBarCreated.push({ alignment, priority });
      return statusItemAt(priority);
    },
  };
}
