// What every connector command shares: the target row, the per-command guard,
// and the sentence that reports how it went.

import { errMsg } from "../../logging.js";
import type { ConnectorCommandDeps } from "../commands.js";
import type { ConnectorOps } from "../connector-client.js";
import { type ConnectorOutcome, describeOutcome } from "../outcome.js";
import { connectorPayloadOf } from "../rows.js";

export type Target = { serviceId: string; itemCount: number };

/**
 * The row VS Code passed, or — when there is none — a picker over the
 * registered connectors. These commands are palette-visible, so `node` is
 * undefined whenever one is run from the palette, a keybinding, or another
 * extension's executeCommand. Returning silently there would look broken;
 * this mirrors what the workflow commands already do with a missing target.
 */
export async function resolveTarget(
  deps: ConnectorCommandDeps,
  node?: unknown,
): Promise<Target | undefined> {
  if (typeof node === "object" && node !== null) {
    const payload = connectorPayloadOf(node as { label: string; payload?: unknown });
    if (payload !== undefined) return payload;
  }
  let statuses: Awaited<ReturnType<ConnectorOps["list"]>>;
  try {
    statuses = await deps.ops.list();
  } catch (e) {
    void deps.window.showErrorMessage(`Nimbus: could not list connectors: ${errMsg(e)}`);
    return undefined;
  }
  if (statuses.length === 0) {
    // An empty picker looks broken; say what is actually true.
    void deps.window.showInformationMessage(
      "Nimbus: no connectors registered. Register one with the Nimbus CLI, or add an MCP connector.",
      {},
    );
    return undefined;
  }
  const chosen = await deps.window.showQuickPick(
    statuses.map((s) => ({
      label: s.serviceId,
      description: `${s.enabled ? s.status : "disabled"} · ${s.itemCount.toLocaleString("en-US")} items`,
      serviceId: s.serviceId,
      itemCount: s.itemCount,
    })),
    { placeHolder: "Pick a connector", matchOnDescription: true },
  );
  if (chosen === undefined) return undefined;
  return { serviceId: chosen.serviceId, itemCount: chosen.itemCount };
}

function report(
  deps: ConnectorCommandDeps,
  verb: string,
  serviceId: string,
  outcome: ConnectorOutcome,
): void {
  const text = describeOutcome(verb, serviceId, outcome);
  // A denial is a decision, so it is information, not an error dialog.
  // `unreachable` is neither: nothing broke and nobody decided, but the action
  // did not happen and only the user can carry it forward — a warning.
  if (outcome.kind === "failed") void deps.window.showErrorMessage(text);
  else if (outcome.kind === "unreachable") void deps.window.showWarningMessage(text);
  else void deps.window.showInformationMessage(text, {});
  deps.refresh();
}

export type RunOp = (
  key: string,
  verb: string,
  serviceId: string,
  op: () => Promise<ConnectorOutcome>,
) => Promise<void>;

export function createRunner(deps: ConnectorCommandDeps): RunOp {
  // Guards a double-click, or a click on a menu built from a stale row. Keyed
  // per connector AND per command, so pausing one while another syncs is fine.
  const inFlight = new Set<string>();
  return async (key, verb, serviceId, op) => {
    const guard = `${serviceId}:${key}`;
    if (inFlight.has(guard)) {
      void deps.window.showInformationMessage(`${verb} ${serviceId} is already in progress.`, {});
      return;
    }
    inFlight.add(guard);
    try {
      report(deps, verb, serviceId, await op());
    } catch (e) {
      // ConnectorOps normalises its own failures, so this is unreachable in
      // production — but a command handler that can reject is worse than a
      // branch that never fires. Refresh here too: `report()` always does,
      // and leaving the view stale after a throw would be an asymmetry with
      // no justification.
      void deps.window.showErrorMessage(`${verb} ${serviceId} failed: ${errMsg(e)}`);
      deps.refresh();
    } finally {
      // Released on every path: a guard that leaked on failure would wedge the
      // command until the window reloaded.
      inFlight.delete(guard);
    }
  };
}
