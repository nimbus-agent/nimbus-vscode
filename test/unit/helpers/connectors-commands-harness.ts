// The connector commands over a faked client, UI and view.

import { vi } from "vitest";
import { createConnectorCommands } from "../../../src/connectors/commands.js";
import type { ConnectorOps } from "../../../src/connectors/connector-client.js";
import { CONNECTOR_CONTEXT } from "../../../src/connectors/rows.js";

export const SENTINEL = "ghp_SUPER_SECRET_VALUE";

export function node(serviceId = "github", itemCount = 1204) {
  return {
    label: serviceId,
    contextValue: CONNECTOR_CONTEXT.active,
    payload: { serviceId, itemCount },
  };
}

export function harness(
  over: { ops?: Partial<ConnectorOps>; window?: Record<string, unknown> } = {},
) {
  const logged: string[] = [];
  const ops = {
    list: vi.fn(async () => [
      {
        serviceId: "github",
        status: "ok",
        lastSyncAt: null,
        nextSyncAt: null,
        intervalMs: 60_000,
        itemCount: 1204,
        lastError: null,
        consecutiveFailures: 0,
        depth: "summary",
        enabled: true,
      },
    ]),
    pause: vi.fn(async () => ({ kind: "applied" }) as const),
    resume: vi.fn(async () => ({ kind: "applied" }) as const),
    sync: vi.fn(async () => ({ kind: "applied", detail: "sync started" }) as const),
    fullSync: vi.fn(async () => ({ kind: "applied" }) as const),
    setConfig: vi.fn(async () => ({ kind: "applied", detail: "interval 15m" }) as const),
    reindex: vi.fn(async () => ({ kind: "applied" }) as const),
    auth: vi.fn(async () => ({ kind: "applied", detail: "scopes: repo" }) as const),
    remove: vi.fn(async () => ({ kind: "applied", detail: "1204 items deleted" }) as const),
    addMcp: vi.fn(async () => ({ kind: "applied" }) as const),
    ...over.ops,
  } as unknown as ConnectorOps;
  const window = {
    // Typed with a rest param (rather than zero args) so `.mock.calls[n]` comes
    // out as `unknown[]`, not an empty tuple — these are asserted on by index
    // and by destructuring below, under noUncheckedIndexedAccess.
    showInformationMessage: vi.fn(async (..._args: unknown[]) => undefined),
    showWarningMessage: vi.fn(async (..._args: unknown[]) => "Remove"),
    showErrorMessage: vi.fn(async (..._args: unknown[]) => undefined),
    showInputBox: vi.fn(async (..._args: unknown[]) => SENTINEL),
    showQuickPick: vi.fn(async (..._args: unknown[]) => undefined),
    withProgress: vi.fn(async (_o: unknown, task: (p: unknown, t: unknown) => Promise<unknown>) =>
      task({ report: () => {} }, { onCancellationRequested: () => ({ dispose: () => {} }) }),
    ),
    ...over.window,
  };
  const refresh = vi.fn();
  const log = {
    info: (m: string) => logged.push(m),
    warn: (m: string) => logged.push(m),
    error: (m: string) => logged.push(m),
    debug: (m: string) => logged.push(m),
  };
  const commands = createConnectorCommands({
    window: window as never,
    ops,
    refresh,
    log: log as never,
  });
  return { commands, ops, window, refresh, logged };
}
