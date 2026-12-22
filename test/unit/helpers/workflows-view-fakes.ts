// Connections, workflows and standing-approval clients for the Workflows view.

import type { StandingRuleView, StandingSuggestion, WorkflowRow } from "@nimbus-dev/client";
import type { ConnectionState } from "../../../src/connection/connection-manager.js";
import type { StandingClientLike } from "../../../src/standing/client.js";
import { rule as standingRule } from "../standing-fixtures.js";

export const CONNECTED: ConnectionState = { kind: "connected", socketPath: "/s" };

export const NOW = 1_700_000_000_000;

export function workflow(over: Partial<WorkflowRow> = {}): WorkflowRow {
  return {
    id: "wf-1",
    name: "nightly-sync",
    description: "Sync everything overnight",
    steps_json: "[]",
    created_at: NOW - 100_000,
    updated_at: NOW - 60_000,
    ...over,
  };
}

export function liveConnection(initial: ConnectionState = CONNECTED) {
  let state = initial;
  const listeners = new Set<(s: ConnectionState) => void>();
  return {
    current: () => state,
    onState: (listener: (s: ConnectionState) => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    set(next: ConnectionState) {
      state = next;
      for (const l of listeners) l(next);
    },
  };
}

export function standingClient(
  over: {
    rules?: StandingRuleView[];
    suggestions?: StandingSuggestion[];
    list?: () => Promise<{ rules: StandingRuleView[] }>;
    sugg?: () => Promise<{ suggestions: StandingSuggestion[] }>;
  } = {},
): StandingClientLike & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    standingList: async () => {
      calls.push("list");
      return over.list ? over.list() : { rules: over.rules ?? [standingRule()] };
    },
    standingSuggestions: async () => {
      calls.push("sugg");
      return over.sugg ? over.sugg() : { suggestions: over.suggestions ?? [] };
    },
    standingShow: async () => {
      throw new Error("not used");
    },
    standingFires: async () => {
      throw new Error("not used");
    },
  };
}
