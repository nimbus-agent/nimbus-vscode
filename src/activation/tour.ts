/**
 * *Show a Tour…*: a local-index read whose commands are text to copy.
 */

import type { CommandUi } from "../command-ui.js";
import type { createUnsupportedLatch } from "../rpc-errors.js";
import { createTourCommands } from "../tour/commands.js";

import type { Core } from "./core.js";

export function registerTour(
  core: Core,
  commandUi: CommandUi,
  unsupportedLatch: ReturnType<typeof createUnsupportedLatch>,
): void {
  const { workspace, register, connectedClient } = core;

  const tour = createTourCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
    folder: () => {
      const uri = workspace.workspaceFolders?.[0]?.uri;
      return uri === undefined || (uri.scheme !== undefined && uri.scheme !== "file")
        ? undefined
        : uri.fsPath;
    },
  });
  register("nimbus.showTour", () => tour.show());
}
