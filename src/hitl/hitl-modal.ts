import type { HitlRequest } from "@nimbus-dev/client";

import { showControls } from "../markdown-text.js";
import type { WindowApi } from "../vscode-shim.js";
import type { HitlAnswer } from "./hitl-router.js";

export function createModalSurface(window: WindowApi) {
  return async (req: HitlRequest): Promise<HitlAnswer> => {
    const answer = await window.showInformationMessage(
      "Nimbus needs your approval",
      { modal: true, detail: showControls(req.prompt) },
      "Approve",
      "Reject",
      "View Details",
    );
    if (answer === "Approve") return "approve";
    if (answer === "Reject") return "reject";
    return answer === "View Details" ? "details" : undefined;
  };
}
