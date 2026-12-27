import type { HitlRequest } from "@nimbus-dev/client";
import { stripControls } from "../markdown-text.js";

/** The whole request as plain text: the question, then everything the Gateway sent with it. */
export function hitlDetailsText(req: HitlRequest): string {
  const details =
    req.details === undefined ? "" : `\n\nDetails\n\n${JSON.stringify(req.details, null, 2)}`;
  const text = stripControls(req.prompt + details);
  return `${text}\n\nThis page is only for reading. Answer in the notification, or click "pending" in the status bar.\n`;
}
