// Configure and re-index a connector.

import type { ConnectorCommandDeps } from "../commands.js";
import type { ReindexDepth } from "../connector-client.js";
import { parseInterval } from "../interval.js";
import { awaitingConsent } from "./consent-wait.js";
import { type RunOp, resolveTarget } from "./run.js";

async function setSyncInterval(
  deps: ConnectorCommandDeps,
  run: RunOp,
  serviceId: string,
): Promise<void> {
  const raw = await deps.window.showInputBox({
    prompt: `Sync interval for ${serviceId}`,
    placeHolder: "15m",
    ignoreFocusOut: true,
    validateInput: (value) => {
      const parsed = parseInterval(value);
      return "error" in parsed ? parsed.error : undefined;
    },
  });
  if (raw === undefined) return;
  const parsed = parseInterval(raw);
  if ("error" in parsed) return;
  await run("config", "Configuring", serviceId, () =>
    deps.ops.setConfig({ serviceId, intervalMs: parsed.ms }),
  );
}

async function setIndexDepth(
  deps: ConnectorCommandDeps,
  run: RunOp,
  serviceId: string,
): Promise<void> {
  const depth = await deps.window.showQuickPick(
    [{ label: "metadata_only" }, { label: "summary" }, { label: "full" }],
    { placeHolder: `Index depth for ${serviceId}` },
  );
  if (depth === undefined) return;
  await run("config", "Configuring", serviceId, () =>
    deps.ops.setConfig({ serviceId, depth: depth.label as ReindexDepth }),
  );
}

export async function configureConnector(
  deps: ConnectorCommandDeps,
  run: RunOp,
  node?: unknown,
): Promise<void> {
  const t = await resolveTarget(deps, node);
  if (t === undefined) return;
  const choice = await deps.window.showQuickPick(
    [
      { label: "Sync interval" },
      { label: "Index depth" },
      { label: "Enable" },
      { label: "Disable" },
    ],
    { placeHolder: `Configure ${t.serviceId}` },
  );
  if (choice === undefined) return;
  if (choice.label === "Sync interval") {
    await setSyncInterval(deps, run, t.serviceId);
    return;
  }
  if (choice.label === "Index depth") {
    await setIndexDepth(deps, run, t.serviceId);
    return;
  }
  const enabled = choice.label === "Enable";
  await run("config", "Configuring", t.serviceId, () =>
    deps.ops.setConfig({ serviceId: t.serviceId, enabled }),
  );
}

export async function reindexConnector(
  deps: ConnectorCommandDeps,
  run: RunOp,
  node?: unknown,
): Promise<void> {
  const t = await resolveTarget(deps, node);
  if (t === undefined) return;
  const depth = await deps.window.showQuickPick(
    [{ label: "metadata_only" }, { label: "summary" }, { label: "full" }],
    { placeHolder: `Re-index ${t.serviceId} at which depth?` },
  );
  if (depth === undefined) return;
  const chosen = depth.label as ReindexDepth;
  if (chosen === "full") {
    const answer = await deps.window.showWarningMessage(
      `Re-index ${t.serviceId} at full depth? This needs your approval and can take a while.`,
      { modal: true },
      "Re-index",
    );
    if (answer !== "Re-index") return;
    await run("reindex", "Re-indexing", t.serviceId, () =>
      awaitingConsent(deps, `Re-indexing ${t.serviceId} — waiting for your consent…`, () =>
        deps.ops.reindex(t.serviceId, chosen),
      ),
    );
    return;
  }
  await run("reindex", "Re-indexing", t.serviceId, () => deps.ops.reindex(t.serviceId, chosen));
}
