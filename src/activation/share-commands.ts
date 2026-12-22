/**
 * Signed shares: the three reads, verifying a file, and *Share a Session…*.
 */
import { stat as nodeStat } from "node:fs/promises";
import { homedir } from "node:os";

import type { CommandUi } from "../command-ui.js";
import type { createVersionGate } from "../gateway-version.js";
import type { createUnsupportedLatch } from "../rpc-errors.js";
import { readRegularFile } from "../scm/read-regular-file.js";
import { pickSession } from "../sessions/pick.js";
import { createShareCommands } from "../share/commands.js";
import { createShareCreateCommands } from "../share/create-commands.js";
import { shareFileFromArg } from "../share/file-arg.js";
import { PROGRESS_LOCATION_NOTIFICATION } from "../vscode-shim.js";

import type { Core } from "./core.js";
import type { EditorHost } from "./editor-host.js";

export function registerShareCommands(deps: {
  core: Core;
  commandUi: CommandUi;
  latch: ReturnType<typeof createUnsupportedLatch>;
  versionGate: ReturnType<typeof createVersionGate>;
  editor: EditorHost;
}): void {
  const { core, commandUi, latch: unsupportedLatch, versionGate, editor } = deps;
  const { window, workspace, commands, register, connectedClient } = core;

  const shareCommands = createShareCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
    fileFromArg: (arg) => shareFileFromArg(arg, window.activeTextEditor, workspace.textDocuments),
    readFile: (path, max) => readRegularFile(path, max),
  });
  register("nimbus.showShares", () => shareCommands.showShares());
  register("nimbus.showShareInbox", () => shareCommands.showInbox());
  register("nimbus.verifyShareFile", (arg) => shareCommands.verify(arg));
  // Share a Session…: the editor starts a signed share and answers the
  // Gateway's consent request for it, and only for it (Gateway 12.13.0).
  const sessionShareCommands = createShareCreateCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
    versionGate,
    platform: process.platform,
    defaultFolder: () => workspace.workspaceFolders?.[0]?.uri.fsPath ?? homedir(),
    // A native Save dialog, as createProofSaver uses; the path is only a default.
    saveDialog: async ({ defaultPath, yaml }) =>
      editor.showSaveDialog(defaultPath, yaml ? { YAML: ["yaml", "yml"] } : { JSON: ["json"] }),
    confirm: (title, detail, ...buttons) =>
      window.showWarningMessage(title, { modal: true, detail }, ...buttons),
    prompt: (message, ...buttons) => window.showWarningMessage(message, {}, ...buttons),
    fileExists: async (path) => {
      try {
        return (await nodeStat(path)).isFile();
      } catch {
        return false;
      }
    },
    reveal: (path) => {
      void commands.executeCommand("revealFileInOS", editor.fileUri(path));
    },
    showShares: () => {
      void shareCommands.showShares();
    },
    pickSession: (sessions) => pickSession(window, sessions, Date.now()),
    progress: (title, body) =>
      Promise.resolve(
        window.withProgress({ location: PROGRESS_LOCATION_NOTIFICATION, title }, (progress) =>
          body((message) => progress.report({ message })),
        ),
      ),
  });
  register("nimbus.shareSession", (arg) => sessionShareCommands.shareSession(arg));
}
