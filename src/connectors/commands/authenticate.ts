// Authenticate a connector: ask for its fields, then send them.

import { type AuthField, authFieldsFor, isKnownProvider } from "../catalog.js";
import type { ConnectorCommandDeps } from "../commands.js";
import { type RunOp, resolveTarget } from "./run.js";

async function promptField(
  deps: ConnectorCommandDeps,
  field: AuthField,
): Promise<string | undefined> {
  return await deps.window.showInputBox({
    prompt: field.label,
    password: field.secret,
    ignoreFocusOut: true,
    ...(field.placeholder === undefined ? {} : { placeHolder: field.placeholder }),
    validateInput: (value) =>
      field.required && value.trim() === "" ? "This field is required." : undefined,
  });
}

// The "add another field" escape hatch for a provider the catalog has never
// heard of: it can send any field the Gateway wants, under any name, one
// name+value pair at a time. Dismissing the NAME prompt (Escape, not an
// empty submission — validateInput blocks that) ends the loop and proceeds
// with whatever was already collected; cancelling a VALUE prompt abandons
// the whole flow, the same rule every other field in this command follows.
async function promptExtraFieldName(deps: ConnectorCommandDeps): Promise<string | undefined> {
  return await deps.window.showInputBox({
    prompt: "Add another field to send? Enter its name, or press Escape to stop.",
    placeHolder: "e.g. awsAccessKeyId",
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() === "" ? "Field name cannot be empty." : undefined),
  });
}

export async function authenticateConnector(
  deps: ConnectorCommandDeps,
  run: RunOp,
  node?: unknown,
): Promise<void> {
  // The one command that is for a connector not set up yet.
  const t = await resolveTarget(deps, node, "any");
  if (t === undefined) return;
  const fields = authFieldsFor(t.serviceId);
  const collected: Record<string, unknown> = {};
  for (const field of fields) {
    const value = await promptField(deps, field);
    // Cancelling any prompt abandons the flow: nothing partial is sent.
    if (value === undefined) return;
    const text = value.trim();
    // Only an optional field can be empty. Not sent, it leaves the Gateway its default.
    if (text !== "") collected[field.name] = text;
  }
  // The catalog has no entry for this provider, so GENERIC_FIELD's single
  // "token" is a guess, not a full credential — offer the escape hatch
  // docs/connectors.md promises: any field, under any name.
  if (!isKnownProvider(t.serviceId)) {
    while (true) {
      const name = await promptExtraFieldName(deps);
      if (name === undefined) break;
      const value = await promptField(deps, {
        name: name.trim(),
        label: `Value for ${name.trim()}`,
        secret: true,
        required: true,
      });
      if (value === undefined) return;
      collected[name.trim()] = value.trim();
    }
  }
  if (fields.length === 0) {
    void deps.window.showInformationMessage(
      `${t.serviceId} authenticates in the browser — the Gateway will open it and listen locally.`,
      {},
    );
  }
  // Field VALUES never reach the log; the field names are safe to name.
  deps.log.info(
    `connector auth: ${t.serviceId} (${Object.keys(collected).join(", ") || "no fields"})`,
  );
  await run("auth", "Authenticating", t.serviceId, () => deps.ops.auth(t.serviceId, collected));
}
