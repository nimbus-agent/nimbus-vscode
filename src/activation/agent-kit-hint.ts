/**
 * The agent-kit hint and *Check Agent Kit*, and the terminal that gets a command
 * typed into it without running.
 */
import { basename } from "node:path";

import { createAgentKit } from "../agent-kit-commands.js";
import type { WorkspaceFolderLike } from "../vscode-shim.js";

import type { Core } from "./core.js";
import type { ActivateDeps } from "./deps.js";
import type { EditorHost } from "./editor-host.js";
import { readWorkspaceMcpJson } from "./workspace-mcp-json.js";

export function createAgentKitHint(
  core: Core,
  overrides: Pick<ActivateDeps, "openTerminalWithCommand" | "readMcpJson">,
  editor: EditorHost,
) {
  const { ctx, window, workspace, log, connection } = core;

  // The agent-kit hint: folder 0 only, read from disk, never sent anywhere.
  const folder0 = (): WorkspaceFolderLike | undefined => workspace.workspaceFolders?.[0];
  // Types a command into a `Nimbus` terminal in folder 0 without running it:
  // the user reads it and presses Enter themselves. Shared by the agent-kit
  // hint and the approvals tab.
  const openTerminalTyped =
    overrides.openTerminalWithCommand ??
    ((cmd: string): void => {
      const cwd = folder0()?.uri.fsPath;
      const terminal = editor.createTerminal(
        cwd === undefined ? { name: "Nimbus" } : { name: "Nimbus", cwd },
      );
      terminal.sendText(cmd, false);
      terminal.show();
    });
  const agentKit = createAgentKit({
    window: window,
    readMcpJson: async () => {
      if (overrides.readMcpJson !== undefined) return await overrides.readMcpJson();
      const f = folder0();
      return f === undefined ? { kind: "unreadable" } : await readWorkspaceMcpJson(f.uri.fsPath);
    },
    folder: () => {
      const f = folder0();
      if (f === undefined) return undefined;
      return {
        name: f.name ?? basename(f.uri.fsPath),
        multiRoot: (workspace.workspaceFolders?.length ?? 0) > 1,
      };
    },
    isTrusted: () => workspace.isTrusted,
    isConnected: () => connection.current().kind === "connected",
    workspaceState: ctx.workspaceState,
    globalState: ctx.globalState,
    openTerminalWithCommand: openTerminalTyped,
    log,
  });
  // Started untrusted, the hint waits for this; the kit's own session flag
  // keeps a later grant or reconnect from showing it twice.
  const trustSub = workspace.onDidGrantWorkspaceTrust?.(() => void agentKit.maybeHint());
  if (trustSub !== undefined) ctx.subscriptions.push(trustSub);

  return { agentKit, openTerminalTyped };
}
