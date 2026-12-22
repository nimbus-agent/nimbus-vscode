/**
 * Verifying the egress ledger and saving a proof for a window of it.
 */

import { errMsg } from "../logging.js";
import { buildProofDocument, egressWindowPresets } from "../sidebar/egress.js";

import type { Core } from "./core.js";
import type { EditorHost } from "./editor-host.js";
import type { Openers } from "./openers.js";

/** A signed proof over the window; an open end is left out, not sent as undefined. */
function proveParams(window: { since?: number | undefined; until?: number | undefined }) {
  const params: { since?: number; until?: number; sign: boolean } = { sign: true };
  if (window.since !== undefined) params.since = window.since;
  if (window.until !== undefined) params.until = window.until;
  return params;
}

export function registerEgressCommands(deps: {
  core: Core;
  saveJson: Openers["saveJson"];
  editor: EditorHost;
}): void {
  const { core, saveJson, editor } = deps;
  const { window, commands, log, nimbus, register } = core;

  register("nimbus.verifyEgress", async () => {
    const client = nimbus();
    if (client === undefined) {
      void window.showWarningMessage("Nimbus: not connected to the Gateway.");
      return;
    }
    try {
      const result = await client.egressVerify();
      if (result.ok) {
        void window.showInformationMessage(
          `Egress ledger intact — ${result.verifiedRows} rows verified.`,
          {},
        );
      } else {
        const at = result.brokenAt ?? "?";
        const reason = result.reason !== undefined ? `: ${result.reason}` : "";
        void window.showErrorMessage(`Egress chain broke at row ${at}${reason}.`);
      }
    } catch (e) {
      const msg = errMsg(e);
      log.warn(`egress verify failed: ${msg}`);
      void window.showErrorMessage(`Nimbus: egress verify failed: ${msg}`);
    }
  });

  register("nimbus.proveEgressWindow", async () => {
    const client = nimbus();
    if (client === undefined) {
      void window.showWarningMessage("Nimbus: not connected to the Gateway.");
      return;
    }
    const presets = egressWindowPresets(Date.now());
    const pick = await window.showQuickPick(
      presets.map((p) => ({ label: p.label })),
      { placeHolder: "Prove egress for which window?" },
    );
    if (pick === undefined) return;
    const preset = presets.find((p) => p.label === pick.label);
    if (preset === undefined) return;
    try {
      const result = await client.egressProveWindow(proveParams(preset));
      const doc = buildProofDocument(result, Date.now());
      const saved = await saveJson(doc.filename, doc.content);
      if (saved === undefined) return;
      const action = await window.showInformationMessage("Egress proof saved.", {}, "Open File");
      if (action === "Open File") {
        await commands.executeCommand("vscode.open", editor.fileUri(saved.fsPath));
      }
    } catch (e) {
      const msg = errMsg(e);
      log.warn(`egress prove failed: ${msg}`);
      void window.showErrorMessage(`Nimbus: egress prove failed: ${msg}`);
    }
  });
}
