import { describe, expect, test } from "vitest";

import {
  type SessionSummary,
  sessionPayloadOf,
  sessionToItem,
  sortSessions,
} from "../../src/sidebar/sessions.js";

describe("sessionToItem", () => {
  const summary: SessionSummary = {
    sessionId: "0123456789abcdef-session",
    lastWriteAt: 1000,
    chunkCount: 4,
    title: null,
    pinned: false,
    pinnedAt: null,
  };

  test("renders a shortened label, relative time + count, and an open command", () => {
    const item = sessionToItem(summary, summary.lastWriteAt + 120_000);
    expect(item.label).toBe("Session 01234567");
    expect(item.description).toBe("2m ago · 4 msgs");
    expect(item.iconId).toBe("comment-discussion");
    expect(item.command?.command).toBe("nimbus.openSession");
    expect(item.command?.arguments?.[0]).toBe(summary.sessionId);
    expect(item.tooltip).toContain(summary.sessionId);
  });

  test("singularizes the message count and keeps short ids whole", () => {
    const item = sessionToItem(
      { ...summary, sessionId: "short", lastWriteAt: 0, chunkCount: 1 },
      0,
    );
    expect(item.label).toBe("Session short");
    expect(item.description).toBe("just now · 1 msg");
  });

  test("a titled session uses the title as label and in the tooltip", () => {
    const item = sessionToItem({ ...summary, title: "Auth refactor" }, 1000);
    expect(item.label).toBe("Auth refactor");
    expect(item.tooltip?.split("\n")[0]).toBe("Auth refactor");
    expect(item.tooltip).toContain(summary.sessionId);
  });

  test("an empty-string title falls back to the short id", () => {
    expect(sessionToItem({ ...summary, title: "" }, 1000).label).toBe("Session 01234567");
  });

  test("a pinned session has the pinned prefix, icon, contextValue and date", () => {
    const item = sessionToItem({ ...summary, pinned: true, pinnedAt: 5000 }, summary.lastWriteAt);
    expect(item.description).toBe("pinned · just now · 4 msgs");
    expect(item.iconId).toBe("pinned");
    expect(item.contextValue).toBe("nimbusSessionPinned");
    expect(item.tooltip).toContain(`Pinned ${new Date(5000).toISOString()}`);
  });

  test("a pinned session without a pin time says just Pinned", () => {
    const item = sessionToItem({ ...summary, pinned: true }, 1000);
    expect(item.tooltip?.split("\n").at(-1)).toBe("Pinned");
  });

  test("an unpinned row has nimbusSession, the payload and a stable id", () => {
    const item = sessionToItem(summary, 1000);
    expect(item.contextValue).toBe("nimbusSession");
    expect(item.payload).toBe(summary);
    expect(item.id).toBe(`session:${summary.sessionId}`);
  });
});

describe("sortSessions", () => {
  const mk = (id: string, pinnedAt: number | null, pinned: boolean): SessionSummary => ({
    sessionId: id,
    lastWriteAt: 0,
    chunkCount: 0,
    title: null,
    pinned,
    pinnedAt,
  });
  test("pinned first by pinnedAt desc, undated pins after, the rest keep order", () => {
    const out = sortSessions([
      mk("u1", null, false),
      mk("p-old", 10, true),
      mk("u2", null, false),
      mk("p-undated", null, true),
      mk("p-new", 20, true),
    ]);
    expect(out.map((s) => s.sessionId)).toEqual(["p-new", "p-old", "p-undated", "u1", "u2"]);
  });
});

describe("sessionPayloadOf", () => {
  const summary: SessionSummary = {
    sessionId: "s",
    lastWriteAt: 1,
    chunkCount: 2,
    title: "t",
    pinned: true,
    pinnedAt: 3,
  };
  test("reads a valid payload off a node", () => {
    expect(sessionPayloadOf({ label: "x", payload: summary })).toEqual(summary);
  });
  test("rejects junk", () => {
    expect(sessionPayloadOf(undefined)).toBeUndefined();
    expect(sessionPayloadOf("s")).toBeUndefined();
    expect(sessionPayloadOf({})).toBeUndefined();
    expect(sessionPayloadOf({ payload: { sessionId: "s" } })).toBeUndefined();
    expect(sessionPayloadOf({ payload: { ...summary, pinned: "yes" } })).toBeUndefined();
  });
  test("rejects an empty session id (the client's clear-all path)", () => {
    expect(sessionPayloadOf({ payload: { ...summary, sessionId: "" } })).toBeUndefined();
  });
});
