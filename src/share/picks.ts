import type { ShareInboxRow, ShareRecord } from "@nimbus-dev/client";
import { isEmailShaped } from "../email-shaped.js";
import { noCodicons, plainLine } from "../markdown-text.js";
import { formatWallTime } from "../sidebar/relative-time.js";

// Pure: shares and received shares as pick items. Every Gateway or peer string
// is one plain line, codicons escaped, an e-mail-shaped one not shown. No `vscode`.

const TEXT_MAX = 80;

export function shownText(s: string): string {
  return s.trim().length === 0 || isEmailShaped(s) ? "(not shown)" : plainLine(s, TEXT_MAX);
}

export type ShareItem = { label: string; description: string; detail: string; share: ShareRecord };
export type InboxItem = { label: string; description: string; detail: string; row: ShareInboxRow };

export function shareItems(shares: readonly ShareRecord[], now: number): ShareItem[] {
  return shares.map((s) => {
    const expiry =
      s.expiresAt === null ? "never expires" : `expires ${formatWallTime(now, s.expiresAt)}`;
    return {
      label: noCodicons(shownText(String(s.kind))),
      description: noCodicons(`to ${shownText(String(s.sink))}`),
      detail: noCodicons(`created ${formatWallTime(now, s.createdAt)} · ${expiry}`),
      share: s,
    };
  });
}

export function inboxItems(rows: readonly ShareInboxRow[], now: number): InboxItem[] {
  return rows.map((r) => ({
    label: noCodicons(shownText(r.originLabel)),
    description: noCodicons(
      `${r.hops} ${r.hops === 1 ? "hop" : "hops"} · ${shownText(String(r.share.body.kind))}`,
    ),
    detail: noCodicons(`received ${formatWallTime(now, r.receivedAt)}`),
    row: r,
  }));
}
