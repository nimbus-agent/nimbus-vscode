// Reading what an attach command did: the chips posted to the chat webview are its only outward trace.
import type { Captured } from "./activation-fixture.js";

export interface WireChip {
  id: string;
  label: string;
  detail: string;
  state: string;
  chars: number;
}

// The most recent "attachments" message posted to the (fake) chat panel — the
// only observable trace of an attach command's effect from outside
// activation/chat-session.ts's closure, since ChatController itself is never exposed.
export function lastAttachments(f: Captured): { chips: readonly WireChip[] } | undefined {
  const msgs = f.postedToWebview.filter(
    (m): m is { type: "attachments"; chips: readonly WireChip[] } =>
      typeof m === "object" && m !== null && (m as { type?: unknown }).type === "attachments",
  );
  return msgs.at(-1);
}
