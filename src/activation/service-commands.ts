/**
 * The commands about your services: feature flags, who is on call, the shift
 * handoff, cost and package history. All local-index reads, so ungated.
 */

import { safeExternalUrl } from "../branch/safety.js";
import type { CommandUi } from "../command-ui.js";
import { createCostCommands } from "../cost/commands.js";
import { createDepsCommands } from "../deps/commands.js";
import { showFlags } from "../flags/commands.js";
import type { createOncallChipController } from "../oncall/chip.js";
import { createOncallCommands } from "../oncall/commands.js";
import { repoUrn, servicesForRepo } from "../services/repo-urn.js";
import type { Briefs } from "./briefs.js";
import type { Core } from "./core.js";
import type { ForgeLookup } from "./forge-lookup.js";
import type { ServiceCaches } from "./service-caches.js";
import type { YourBranch } from "./your-branch.js";

export function registerServiceCommands(deps: {
  core: Core;
  commandUi: CommandUi;
  openReadonlyJson: CommandUi["open"];
  caches: ServiceCaches;
  branch: YourBranch;
  forge: ForgeLookup;
  servicePickCatalog: Briefs["servicePickCatalog"];
  oncallChip: ReturnType<typeof createOncallChipController>;
  /** The Incidents view's row, resolved from its own last load. */
  incidentRow: (arg: unknown) => { service?: string | null } | undefined;
}) {
  const { core, commandUi, openReadonlyJson, caches, servicePickCatalog, oncallChip } = deps;
  const { window, nimbus, register, connectedClient } = core;
  const { activeFile: branchActiveFile, repositories } = deps.branch;
  const { forgeInRepos } = deps.forge;
  const {
    latch: unsupportedLatch,
    catalog: catalogCache,
    oncallService: oncallServiceCache,
    cost: costCache,
  } = caches;

  register("nimbus.showFlags", () =>
    showFlags({
      client: () => nimbus(),
      services: servicePickCatalog,
      window: {
        showQuickPick: (items, options) => window.showQuickPick(items, options),
        showErrorMessage: (m) => window.showErrorMessage(m),
        showInformationMessage: (m) => window.showInformationMessage(m, {}),
      },
      open: openReadonlyJson,
      safeUrl: safeExternalUrl,
    }),
  );
  // Who is on call and the shift handoff: local-index reads, no model, so
  // outside the egress gate. The handoff's service box is pre-filled with the
  // active file's first declared service, read from the catalog only if it is
  // already cached.
  const firstDeclaredService = (): string | undefined => {
    const file = branchActiveFile();
    if (file === undefined) return undefined;
    const forge = forgeInRepos(repositories(), file);
    if (forge === undefined) return undefined;
    const services = catalogCache.peek()?.services;
    if (services === undefined) return undefined;
    return servicesForRepo(services, repoUrn(forge)).find((s) => s.declared)?.id;
  };

  const oncallCommands = createOncallCommands({
    ...commandUi,
    readNow: () => oncallChip.readNow(),
    client: connectedClient,
    latch: unsupportedLatch,
    firstDeclaredService,
    readNowFor: (service, opts) => oncallServiceCache.get(service, opts),
    services: servicePickCatalog,
  });
  register("nimbus.showOncallNow", () => oncallCommands.showNow());
  // From an incident row, the service comes from the view's own last load,
  // never from the payload; a row no longer in it falls through to the pick.
  register("nimbus.showOncallNowFor", (arg) => {
    const service = deps.incidentRow(arg)?.service;
    return oncallCommands.showNowFor(service == null ? arg : { service });
  });
  const costCommands = createCostCommands({
    ...commandUi,
    read: (target, period, opts) => costCache.get(target, period, opts),
    client: connectedClient,
    latch: unsupportedLatch,
    services: servicePickCatalog,
  });
  register("nimbus.showCostFor", (arg) => costCommands.showCostFor(arg));
  const depsCommands = createDepsCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
    editor: () => {
      const editor = window.activeTextEditor;
      if (editor === undefined) return undefined;
      const { document, selection } = editor;
      return {
        fileName: document.fileName,
        selectionText: selection.isEmpty ? "" : document.getText(selection),
        line: selection.active.line,
        lineAt: (line) => document.lineAt(line).text,
      };
    },
  });
  register("nimbus.showPackageHistory", () => depsCommands.showHistory());

  return { oncallCommands, firstDeclaredService };
}

export type ServiceCommands = ReturnType<typeof registerServiceCommands>;

/** Registered apart from the other on-call commands, after the shares. */
export function registerHandoffCommands(core: Core, { oncallCommands }: ServiceCommands): void {
  const { register } = core;

  register("nimbus.showOncallHandoff", () => oncallCommands.showHandoff());
  register("nimbus.showOncallHandoffFor", () => oncallCommands.showHandoffFor());
}
