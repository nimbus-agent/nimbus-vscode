/**
 * The morning briefing, the tour and Show Person: local-index reads, so ungated.
 */

import { createBriefingCommands } from "../briefing/commands.js";
import type { CommandUi } from "../command-ui.js";
import { createPeopleCommands } from "../people/commands.js";

import type { Core } from "./core.js";
import type { ServiceCaches } from "./service-caches.js";
import { registerTour } from "./tour.js";
import type { YourBranch } from "./your-branch.js";

export function registerBriefingAndPeople(deps: {
  core: Core;
  commandUi: CommandUi;
  caches: ServiceCaches;
  branch: YourBranch;
}): { briefingReady: () => void } {
  const { core, commandUi, caches } = deps;
  const { connection, register, connectedClient, settings, log } = core;
  const { latch: unsupportedLatch, personCache, knownPeople } = caches;
  const branchView = deps.branch.view;

  // The morning briefing, the tour and Show Person read the local index and
  // reach no model, so none is gated. The briefing commands only read stored
  // runs; running one stays at the terminal.
  const briefing = createBriefingCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
    notify: () => settings.briefingNotify(),
  });
  register("nimbus.showBriefing", () => briefing.showLatest());
  register("nimbus.showEarlierBriefings", () => briefing.showEarlier());

  registerTour(core, commandUi, unsupportedLatch);

  // A reviewer row resolves only through the view's map of its last load;
  // anything else, the palette included, picks from the people met here.
  const people = createPeopleCommands({
    ...commandUi,
    cache: personCache,
    known: () => knownPeople.list(),
    resolveReviewer: (arg) => branchView.reviewer(arg),
    connected: () => connection.current().kind === "connected",
    client: connectedClient,
    latch: unsupportedLatch,
  });
  register("nimbus.showPerson", (arg) => people.showPerson(arg));

  return {
    briefingReady: () => {
      // A fixed line: the error could carry what the notice must not.
      briefing.onReady().catch(() => log.warn("the briefing notice could not be shown"));
    },
  };
}
