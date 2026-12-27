import type { HitlRequest } from "@nimbus-dev/client";

import type { WindowApi } from "../vscode-shim.js";
import type { HitlAnswer } from "./hitl-router.js";
import { unlinked, visibleText } from "./hitl-typed.js";

/**
 * Each run of space holding a line break becomes one mark. Whole runs are matched and then
 * looked at: a pattern that seeks the break inside a run backtracks on a long one without.
 */
function onOneLine(s: string): string {
  return s.replace(/\s+/g, (run) => (run.includes("\n") ? " · " : run));
}

/**
 * An ERROR-level notification, though nothing is wrong: it is the only kind with buttons that VS
 * Code leaves on the screen. Any other is hidden after some 10 seconds, and the Gateway then waits
 * for an answer to a question nobody can see.
 */
export function createToastSurface(window: WindowApi) {
  return async (req: HitlRequest): Promise<HitlAnswer> => {
    // A notification runs lines together, so mark where they were. Its text is untrusted and VS
    // Code would make links in it clickable.
    const text = unlinked(visibleText(onOneLine(req.prompt.trim())));
    const answer = await window.showErrorMessage(
      `Nimbus needs your approval: ${text}`,
      {},
      "Approve",
      "Reject",
      "View Details",
    );
    if (answer === "Approve") return "approve";
    if (answer === "Reject") return "reject";
    return answer === "View Details" ? "details" : undefined;
  };
}
