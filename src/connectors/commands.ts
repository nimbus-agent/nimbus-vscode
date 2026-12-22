import type { Logger } from "../logging.js";
import type { WindowApi } from "../vscode-shim.js";
import { authenticateConnector } from "./commands/authenticate.js";
import { configureConnector, reindexConnector } from "./commands/indexing.js";
import { addMcpConnector, removeConnector } from "./commands/membership.js";
import { createRunner, type RunOp, resolveTarget } from "./commands/run.js";
import type { ConnectorOps } from "./connector-client.js";

export interface ConnectorCommandDeps {
  window: WindowApi;
  ops: ConnectorOps;
  refresh: () => void;
  log: Logger;
}

async function syncConnector(
  deps: ConnectorCommandDeps,
  run: RunOp,
  node?: unknown,
): Promise<void> {
  const t = await resolveTarget(deps, node);
  if (t === undefined) return;
  await run("sync", "Syncing", t.serviceId, () => deps.ops.sync(t.serviceId));
}

async function fullResyncConnector(
  deps: ConnectorCommandDeps,
  run: RunOp,
  node?: unknown,
): Promise<void> {
  const t = await resolveTarget(deps, node);
  if (t === undefined) return;
  const answer = await deps.window.showWarningMessage(
    `Full re-sync of ${t.serviceId}? This clears its sync cursor and re-reads everything from the source.`,
    { modal: true },
    "Full re-sync",
  );
  if (answer !== "Full re-sync") return;
  await run("full-resync", "Re-syncing", t.serviceId, () => deps.ops.fullSync(t.serviceId));
}

async function pauseConnector(
  deps: ConnectorCommandDeps,
  run: RunOp,
  node?: unknown,
): Promise<void> {
  const t = await resolveTarget(deps, node);
  if (t === undefined) return;
  await run("pause", "Pausing", t.serviceId, () => deps.ops.pause(t.serviceId));
}

async function resumeConnector(
  deps: ConnectorCommandDeps,
  run: RunOp,
  node?: unknown,
): Promise<void> {
  const t = await resolveTarget(deps, node);
  if (t === undefined) return;
  await run("resume", "Resuming", t.serviceId, () => deps.ops.resume(t.serviceId));
}

export function createConnectorCommands(
  deps: ConnectorCommandDeps,
): Record<string, (node?: unknown) => Promise<void>> {
  const run = createRunner(deps);
  return {
    "nimbus.syncConnector": (node) => syncConnector(deps, run, node),
    "nimbus.fullResyncConnector": (node) => fullResyncConnector(deps, run, node),
    "nimbus.pauseConnector": (node) => pauseConnector(deps, run, node),
    "nimbus.resumeConnector": (node) => resumeConnector(deps, run, node),
    "nimbus.configureConnector": (node) => configureConnector(deps, run, node),
    "nimbus.reindexConnector": (node) => reindexConnector(deps, run, node),
    "nimbus.authenticateConnector": (node) => authenticateConnector(deps, run, node),
    "nimbus.addMcpConnector": () => addMcpConnector(deps, run),
    "nimbus.removeConnector": (node) => removeConnector(deps, run, node),
  };
}
