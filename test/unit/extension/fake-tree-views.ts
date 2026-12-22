// The sidebar tree views activation registers: each view's data provider, and its visibility events.
import { vi } from "vitest";
import type { WindowApi } from "../../../src/vscode-shim.js";

// The minimal shape the extension registers per tree view, captured so tests
// can drive getChildren/getTreeItem exactly as VS Code would.
export interface RegisteredProvider {
  getTreeItem(element: unknown): { label: string; iconPath?: unknown };
  getChildren(element?: unknown): unknown[] | Promise<unknown[]>;
}

export function makeFakeTreeViews(initiallyVisible: boolean): {
  treeProviders: Map<string, RegisteredProvider>;
  registerTreeDataProvider: WindowApi["registerTreeDataProvider"];
  createTreeView: WindowApi["createTreeView"];
  /** Fires a created TreeView's onDidChangeVisibility listeners, as VS Code does. */
  fireTreeVisibility: (viewId: string, visible: boolean) => void;
} {
  const treeProviders = new Map<string, RegisteredProvider>();
  const treeVisibilityListeners = new Map<string, Array<(e: { visible: boolean }) => void>>();
  return {
    treeProviders,
    registerTreeDataProvider: vi.fn((viewId: string, provider: unknown) => {
      treeProviders.set(viewId, provider as RegisteredProvider);
      return { dispose: () => undefined };
    }),
    createTreeView: vi.fn((viewId: string, options: { treeDataProvider: unknown }) => {
      treeProviders.set(viewId, options.treeDataProvider as RegisteredProvider);
      return {
        reveal: vi.fn(async () => undefined),
        visible: initiallyVisible,
        onDidChangeVisibility: (listener: (e: { visible: boolean }) => void) => {
          const listeners = treeVisibilityListeners.get(viewId) ?? [];
          listeners.push(listener);
          treeVisibilityListeners.set(viewId, listeners);
          return {
            dispose: () => {
              const at = listeners.indexOf(listener);
              if (at >= 0) listeners.splice(at, 1);
            },
          };
        },
        dispose: () => undefined,
      };
    }) as unknown as WindowApi["createTreeView"],
    fireTreeVisibility: (viewId, visible) => {
      for (const l of [...(treeVisibilityListeners.get(viewId) ?? [])]) l({ visible });
    },
  };
}
