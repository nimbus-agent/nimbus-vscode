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
  const { register, connectedClient } = core;

  const tour = createTourCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
  });
  register("nimbus.showTour", () => tour.show());
}
