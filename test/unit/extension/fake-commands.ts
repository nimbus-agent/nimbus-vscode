// The command registry double: what was registered, and execution that dispatches to it.
import { vi } from "vitest";
import type { CommandsApi } from "../../../src/vscode-shim.js";

export function makeFakeCommands() {
  const commandHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const commands: CommandsApi = {
    executeCommand: vi.fn(async (id: string) => {
      const h = commandHandlers.get(id);
      if (h !== undefined) await h();
      return undefined;
    }),
    registerCommand: (id, h) => {
      commandHandlers.set(id, h);
      return { dispose: () => commandHandlers.delete(id) };
    },
  };
  return { commands, commandHandlers };
}
