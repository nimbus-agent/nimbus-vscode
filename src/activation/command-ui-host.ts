/**
 * The window-backed `CommandUi` that the command flows program against.
 */

import { safeExternalUrl } from "../branch/safety.js";
import type { CommandUi } from "../command-ui.js";
import type { ProgressRunner } from "../egress/gated-client.js";

import type { Core } from "./core.js";

export function createCommandUi(
  core: Core,
  runWithProgress: ProgressRunner,
  openReadonlyJson: CommandUi["open"],
): CommandUi {
  const { window, log } = core;

  const commandUi: CommandUi = {
    pick: (items, opts) => window.showQuickPick(items, opts),
    input: ({ prompt, value, validateInput }) =>
      window.showInputBox({ prompt, value, validateInput }),
    withProgress: runWithProgress,
    open: openReadonlyJson,
    info: (m, ...items) => window.showInformationMessage(m, {}, ...items),
    warn: (m, ...items) => window.showWarningMessage(m, {}, ...items),
    error: (m, ...items) => window.showErrorMessage(m, {}, ...items),
    now: () => Date.now(),
    safeUrl: safeExternalUrl,
    log,
  };

  return commandUi;
}
