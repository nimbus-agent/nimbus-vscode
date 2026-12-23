import { vi } from "vitest";
import type { Core } from "../../../src/activation/core.js";

/** A `Core` whose every collaborator is a spy, plus the commands it registered. */
export function fakeCore(overrides: { client?: unknown; folders?: string[] } = {}) {
  const commandsById = new Map<string, (...args: unknown[]) => unknown>();
  const client = overrides.client;
  const window = {
    activeTextEditor: undefined as unknown,
    showQuickPick: vi.fn(async (): Promise<unknown> => undefined),
    showInputBox: vi.fn(async (): Promise<unknown> => undefined),
    showInformationMessage: vi.fn(async (): Promise<unknown> => undefined),
    showWarningMessage: vi.fn(async (): Promise<unknown> => undefined),
    showErrorMessage: vi.fn(async (): Promise<unknown> => undefined),
    createOutputChannel: vi.fn(() => ({ appendLine: vi.fn(), show: vi.fn(), dispose: vi.fn() })),
    createStatusBarItem: vi.fn(() => ({ dispose: vi.fn() })),
    withProgress: vi.fn(
      async (_options: unknown, body: (p: unknown, token: unknown) => Promise<unknown>) =>
        await body(progress, "token"),
    ),
  };
  const progress = { report: vi.fn() };
  const workspace = {
    workspaceFolders: overrides.folders?.map((fsPath) => ({ uri: { fsPath } })),
    textDocuments: [],
    isTrusted: true,
    onDidGrantWorkspaceTrust: vi.fn(() => ({ dispose: vi.fn() })),
  };
  const commands = { executeCommand: vi.fn(async () => undefined) };
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const settings = {
    agents: vi.fn(() => ["a", "b"]),
    showFlagHover: vi.fn(() => true),
    showHoverBlame: vi.fn(() => true),
    branchForgeHosts: vi.fn(() => ({})),
    approvalsShowStatusBarItem: vi.fn(() => true),
    approvalsNotify: vi.fn(() => true),
    briefingNotify: vi.fn(() => false),
  };
  const connection = {
    current: vi.fn(() => ({ kind: client === undefined ? "disconnected" : "connected" })),
    noteTransportFailure: vi.fn(),
  };
  const memento = () => ({ get: vi.fn(), update: vi.fn(async () => undefined) });
  const ctx = {
    subscriptions: [] as { dispose(): void }[],
    workspaceState: memento(),
    globalState: memento(),
  };
  const openExternalUrl = vi.fn(async () => undefined);
  const core = {
    ctx,
    window,
    workspace,
    commands,
    log,
    settings,
    connection,
    nimbus: () => client,
    connectedClient: () => client,
    register: (id: string, handler: (...args: unknown[]) => unknown) => {
      commandsById.set(id, handler);
    },
    openExternalUrl,
  } as unknown as Core;

  return {
    core,
    ctx,
    window,
    progress,
    workspace,
    commands,
    log,
    settings,
    connection,
    openExternalUrl,
    ids: (): string[] => [...commandsById.keys()],
    run: async (id: string, ...args: unknown[]): Promise<unknown> => {
      const handler = commandsById.get(id);
      if (handler === undefined) throw new Error(`not registered: ${id}`);
      return await handler(...args);
    },
  };
}

/** A collaborator factory's argument, as its mock captured it. */
export function captured(mock: {
  mock: { calls: unknown[][] };
}): Record<string, (...args: unknown[]) => unknown> {
  const arg = mock.mock.calls.at(-1)?.[0];
  if (arg === undefined) throw new Error("the factory was not called");
  return arg as Record<string, (...args: unknown[]) => unknown>;
}
