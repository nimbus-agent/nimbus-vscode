/**
 * The Incidents view's commands, incident debt and the gated On-call brief.
 */

import { stat as nodeStat } from "node:fs/promises";

import { type OncallBriefDeps, runOncallBrief } from "../briefs/oncall-command.js";
import type { CommandUi } from "../command-ui.js";
import { openFileAt } from "../context/real-context-view.js";
import type { createEgressGate } from "../egress/gate.js";
import { gateOncallBrief, type ProgressRunner } from "../egress/gated-client.js";
import type { createVersionGate } from "../gateway-version.js";
import { createIncidentCommands } from "../incidents/commands.js";
import { createDebtCommand } from "../incidents/debt-commands.js";
import { classifyIncidentError, latchedIncident } from "../incidents/errors.js";
import type { createIncidentsView } from "../incidents/incidents-view.js";
import type { createUnsupportedLatch } from "../rpc-errors.js";

import { defaultAttachFs } from "./attach-fs.js";
import type { Core } from "./core.js";
import type { ServiceCommands } from "./service-commands.js";

export function registerIncidentCommands(deps: {
  core: Core;
  commandUi: CommandUi;
  latch: ReturnType<typeof createUnsupportedLatch>;
  incidents: ReturnType<typeof createIncidentsView>;
  versionGate: ReturnType<typeof createVersionGate>;
  egressGate: ReturnType<typeof createEgressGate>;
  runWithProgress: ProgressRunner;
  firstDeclaredService: ServiceCommands["firstDeclaredService"];
}): void {
  const { core, commandUi, latch: unsupportedLatch, incidents, versionGate } = deps;
  const { egressGate, runWithProgress, firstDeclaredService } = deps;
  const { log, connection, register, connectedClient, workspace } = core;

  // The incident commands: a row resolves only through the view's host-held
  // map; anything else picks from the view's last load.
  const incidentCommands = createIncidentCommands({
    ...commandUi,
    view: incidents,
    client: connectedClient,
    latch: unsupportedLatch,
    versionGate,
  });
  register("nimbus.showIncidentRecord", (arg) => incidentCommands.showRecord(arg));
  register("nimbus.showIncidentTimeline", (arg) => incidentCommands.showTimeline(arg));
  register("nimbus.showIncidentFindings", (arg) => incidentCommands.showFindings(arg));
  register("nimbus.showIncidentTimelineVersion", (arg) =>
    incidentCommands.showTimelineVersion(arg),
  );
  register("nimbus.showIncidentFindingsAll", (arg) => incidentCommands.showFindingsAll(arg));
  register("nimbus.showIncidentCascade", () => incidentCommands.showCascade());
  register("nimbus.refreshIncidents", () => incidentCommands.refresh());
  // Incident debt: `git log` on the Gateway's machine over its own roots, no
  // model and nothing written, so outside the gate.
  const debtCommand = createDebtCommand({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
    folders: () =>
      (workspace.workspaceFolders ?? [])
        .filter((f) => (f.uri.scheme ?? "file") === "file")
        .map((f) => f.uri.fsPath),
    realpath: (p) => defaultAttachFs.realpath(p),
    isFile: async (p) => {
      try {
        return (await nodeStat(p)).isFile();
      } catch {
        return false;
      }
    },
    openSymbol: (path, symbol) => openFileAt(path, undefined, symbol),
  });
  register("nimbus.showIncidentDebt", () => debtCommand.show());
  register("nimbus.goToDebtSymbol", () => debtCommand.goTo());

  // The On-call brief: gated under "brief", with the client resolved only
  // after the preview clears. The bare pick lists the open PagerDuty records,
  // an ungated local read.
  const oncallBriefDeps: OncallBriefDeps = {
    ...commandUi,
    gated: gateOncallBrief(connectedClient, egressGate, runWithProgress),
    connected: () => connection.current().kind === "connected",
    listOpen: async () => {
      const latched = latchedIncident("incident.list", unsupportedLatch);
      if (latched !== undefined) return { ok: false, reason: latched };
      const client = connectedClient();
      if (client === undefined) {
        return { ok: false, reason: "Nimbus: not connected to the Gateway." };
      }
      try {
        const r = await client.incidentList({ open: true, source: "pagerduty", limit: 50 });
        return { ok: true, records: r.records };
      } catch (e) {
        const failure = classifyIncidentError(e, "incident.list", unsupportedLatch, log);
        return { ok: false, reason: failure.message };
      }
    },
    resolveRow: (arg) => incidents.resolve(arg),
    firstDeclaredService,
    latch: unsupportedLatch,
  };
  register("nimbus.brief.oncall", (arg) => runOncallBrief(oncallBriefDeps, arg));
}
