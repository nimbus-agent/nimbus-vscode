import {
  type SessionSummary,
  sessionDescription,
  sessionLabel,
  sortSessions,
} from "../sidebar/sessions.js";
import type { WindowApi } from "../vscode-shim.js";
import { cleanForPick } from "./text.js";

/**
 * The session Quick Pick the session commands and "Show Tool Calls…" share.
 * Sorted pinned first; resolves `undefined` on Esc.
 */
export async function pickSession(
  window: Pick<WindowApi, "showQuickPick">,
  sessions: readonly SessionSummary[],
  now: number,
): Promise<SessionSummary | undefined> {
  const chosen = await window.showQuickPick(
    sortSessions(sessions).map((s) => ({
      label: cleanForPick(sessionLabel(s), 200),
      description: cleanForPick(sessionDescription(s, now), 200),
      session: s,
    })),
    { placeHolder: "Pick a session", matchOnDescription: true },
  );
  return chosen?.session;
}
