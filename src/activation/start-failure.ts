/** How a Gateway start failed: kept for the status bar and the troubleshooter, and said to the user. */

import type { AutoStartResult } from "../connection/auto-start.js";
import type { WindowApi } from "../vscode-shim.js";

const INSTALL_GUIDE = "Install Guide";
const INSTALL_GUIDE_URL = "https://nimbus-agent.dev/user-guide/install/";

export type FailedStart = Exclude<AutoStartResult, { kind: "ok" }>;

/** Why the last automatic start failed, until a connection succeeds. */
export interface StartFailure {
  current(): string | undefined;
  /** True for the first failure since the last connection: the one the user is told about. */
  record(failed: FailedStart): boolean;
  clear(): void;
}

/** Node's wording for a command that is not on the PATH: `spawn nimbus ENOENT`. */
function isCommandNotFound(failed: FailedStart): boolean {
  return failed.kind === "spawn-error" && failed.message.includes("ENOENT");
}

function reasonOf(failed: FailedStart): string {
  if (isCommandNotFound(failed)) return "the nimbus command was not found on your PATH";
  if (failed.kind === "spawn-error") return failed.message;
  return `nothing answered at ${failed.socketPath} in time`;
}

export function createStartFailure(): StartFailure {
  let reason: string | undefined;
  return {
    current: () => reason,
    record: (failed) => {
      const first = reason === undefined;
      reason = reasonOf(failed);
      return first;
    },
    clear: () => {
      reason = undefined;
    },
  };
}

/** The error notification of a failed start, with the install guide when `nimbus` is not there. */
export async function showStartFailure(
  window: WindowApi,
  openExternalUrl: (url: string) => Promise<void>,
  failed: FailedStart,
): Promise<void> {
  if (isCommandNotFound(failed)) {
    const choice = await window.showErrorMessage(
      "Nimbus is not installed, or the nimbus command is not on your PATH.",
      {},
      INSTALL_GUIDE,
    );
    if (choice === INSTALL_GUIDE) await openExternalUrl(INSTALL_GUIDE_URL);
  } else if (failed.kind === "spawn-error") {
    void window.showErrorMessage(`Could not start Nimbus Gateway: ${failed.message}`);
  } else {
    void window.showErrorMessage(
      `Timed out waiting for Nimbus Gateway socket at ${failed.socketPath}.`,
    );
  }
}
