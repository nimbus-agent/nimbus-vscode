// Add an MCP connector, and remove any connector. Both wait for the owner's consent.

import type { ConnectorCommandDeps } from "../commands.js";
import { awaitingConsent } from "./consent-wait.js";
import { type RunOp, resolveTarget } from "./run.js";

export async function addMcpConnector(deps: ConnectorCommandDeps, run: RunOp): Promise<void> {
  const serviceId = await deps.window.showInputBox({
    prompt: "Connector id",
    placeHolder: "mcp_acme",
    ignoreFocusOut: true,
    validateInput: (value) =>
      /^mcp_[a-z0-9_]{1,62}$/.test(value.trim())
        ? undefined
        : "Must look like mcp_name (lowercase letters, digits, underscores).",
  });
  if (serviceId === undefined) return;
  const commandLine = await deps.window.showInputBox({
    prompt: "Command line the Gateway will run",
    placeHolder: "npx -y @acme/mcp-server",
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() === "" ? "This field is required." : undefined),
  });
  if (commandLine === undefined) return;
  const id = serviceId.trim();
  await run("add-mcp", "Adding", id, () =>
    awaitingConsent(deps, `Adding ${id} — waiting for your consent…`, () =>
      deps.ops.addMcp(id, commandLine.trim()),
    ),
  );
}

export async function removeConnector(
  deps: ConnectorCommandDeps,
  run: RunOp,
  node?: unknown,
): Promise<void> {
  const t = await resolveTarget(deps, node);
  if (t === undefined) return;
  const count = t.itemCount.toLocaleString("en-US");
  const answer = await deps.window.showWarningMessage(
    `Remove ${t.serviceId}? This deletes its ${count} indexed items and clears its stored credentials.`,
    { modal: true },
    "Remove",
  );
  if (answer !== "Remove") return;
  await run("remove", "Removing", t.serviceId, () =>
    awaitingConsent(deps, `Removing ${t.serviceId} — waiting for your consent…`, () =>
      deps.ops.remove(t.serviceId),
    ),
  );
}
