// Small things several wiring tests read: a view repaint, a brief's common fields, the refusal shown
// before a connection.

import { vi } from "vitest";
import type { Captured } from "./activation-fixture.js";

export const NOT_CONNECTED_YET =
  'Nimbus is not connected to the Gateway yet. Try again in a moment, or run "Nimbus: Reconnect to Gateway".';

// Subscribes to a registered tree view's change event — the only trace a
// refresh() leaves from outside the extension.
export function onViewChange(f: Captured, viewId: string): ReturnType<typeof vi.fn> {
  const provider = f.treeProviders.get(viewId) as unknown as
    | { onDidChangeTreeData?: (listener: () => void) => unknown }
    | undefined;
  if (provider?.onDidChangeTreeData === undefined) throw new Error(`${viewId} has no change event`);
  const listener = vi.fn();
  provider.onDidChangeTreeData(listener);
  return listener;
}

export const BRIEF_BASE = { agentVersion: 1, generatedAt: 0, latencyMs: 1, gaps: [] };
