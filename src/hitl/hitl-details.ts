import type { HitlRequest } from "@nimbus-dev/client";
import { jsonText, showControls } from "../markdown-text.js";

/** The whole request as plain text: the question, then everything the Gateway sent with it. */
export function hitlDetailsText(req: HitlRequest): string {
  const details = req.details === undefined ? "" : `\n\nDetails\n\n${jsonText(req.details)}`;
  return `${showControls(req.prompt)}${details}\n\nThis page is only for reading. Answer in the notification, or click "pending" in the status bar.\n`;
}
