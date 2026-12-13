import { formatRelativeTime } from "./relative-time.js";
import type { SidebarItem } from "./tree-view.js";

// One persisted chat session, as summarised by the Gateway's session store
// (session_id, last write time, message count). Structurally identical to the
// client's SessionListEntry; owned here so the view module stays client-free.
export interface SessionSummary {
  sessionId: string;
  lastWriteAt: number;
  chunkCount: number;
  title: string | null;
  pinned: boolean;
  pinnedAt: number | null;
}

export function shortId(sessionId: string): string {
  return sessionId.length > 12 ? sessionId.slice(0, 8) : sessionId;
}

export function sessionLabel(s: SessionSummary): string {
  return typeof s.title === "string" && s.title !== ""
    ? s.title
    : `Session ${shortId(s.sessionId)}`;
}

export function sessionDescription(s: SessionSummary, now: number): string {
  const msgs = `${s.chunkCount} msg${s.chunkCount === 1 ? "" : "s"}`;
  const base = `${formatRelativeTime(now, s.lastWriteAt)} · ${msgs}`;
  return s.pinned ? `pinned · ${base}` : base;
}

// Pinned sessions first (most recently pinned first), then the rest in the
// order the Gateway gave. Array.prototype.sort is stable.
export function sortSessions(list: readonly SessionSummary[]): SessionSummary[] {
  const pinned = list.filter((s) => s.pinned).sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0));
  return [...pinned, ...list.filter((s) => !s.pinned)];
}

export function sessionToItem(summary: SessionSummary, now: number): SidebarItem {
  const msgs = `${summary.chunkCount} msg${summary.chunkCount === 1 ? "" : "s"}`;
  const lines: string[] = [];
  if (typeof summary.title === "string" && summary.title !== "") lines.push(summary.title);
  lines.push(summary.sessionId);
  lines.push(`Last active ${new Date(summary.lastWriteAt).toISOString()} · ${msgs}`);
  if (summary.pinned) {
    lines.push(
      summary.pinnedAt === null ? "Pinned" : `Pinned ${new Date(summary.pinnedAt).toISOString()}`,
    );
  }
  return {
    id: `session:${summary.sessionId}`,
    label: sessionLabel(summary),
    description: sessionDescription(summary, now),
    tooltip: lines.join("\n"),
    iconId: summary.pinned ? "pinned" : "comment-discussion",
    contextValue: summary.pinned ? "nimbusSessionPinned" : "nimbusSession",
    payload: summary,
    command: {
      command: "nimbus.openSession",
      title: "Open Session",
      arguments: [summary.sessionId],
    },
  };
}

// Menus receive the tree node; read the session back off it defensively.
export function sessionPayloadOf(node: unknown): SessionSummary | undefined {
  if (typeof node !== "object" || node === null) return undefined;
  const p = (node as { payload?: unknown }).payload;
  if (typeof p !== "object" || p === null) return undefined;
  const r = p as Record<string, unknown>;
  if (
    typeof r.sessionId !== "string" ||
    // An empty id is the client's clear-all path; never act on one.
    r.sessionId === "" ||
    typeof r.lastWriteAt !== "number" ||
    typeof r.chunkCount !== "number" ||
    typeof r.pinned !== "boolean" ||
    !(r.title === null || typeof r.title === "string") ||
    !(r.pinnedAt === null || typeof r.pinnedAt === "number")
  ) {
    return undefined;
  }
  return {
    sessionId: r.sessionId,
    lastWriteAt: r.lastWriteAt,
    chunkCount: r.chunkCount,
    title: r.title,
    pinned: r.pinned,
    pinnedAt: r.pinnedAt,
  };
}
