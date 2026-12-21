import type { MemoryListResult, StoredMemory } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { renderMemory } from "../../src/memory/render.js";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const H = 3_600_000;

function mem(i: number, over: Partial<StoredMemory> = {}): StoredMemory {
  return {
    id: `mem_${String(i).padStart(16, "0")}`,
    sessionId: `sess-${i}`,
    summary: `summary ${i}`,
    turnCount: 3,
    startedAt: NOW - (i + 1) * H,
    endedAt: NOW - i * H,
    createdAt: NOW - i * H,
    embedded: true,
    ...over,
  };
}

function result(over: Partial<MemoryListResult> = {}): MemoryListResult {
  const memories = over.memories ?? [mem(2), mem(1)];
  return {
    enabled: true,
    retentionDays: 90,
    pendingTurns: 4,
    total: memories.length,
    memories,
    ...over,
  };
}

describe("renderMemory", () => {
  it("the status lines", () => {
    const out = renderMemory(result(), NOW);
    expect(out).toContain("on");
    expect(out).toContain("90 days");
    expect(out).toContain("4 turns");
    expect(out).toContain("2 memories");
    expect(out).not.toContain("not shown");
  });

  it("off says how to turn it on", () => {
    expect(renderMemory(result({ enabled: false }), NOW)).toContain("[memory] episodic = true");
  });

  it("newest first, without changing the input", () => {
    const r = result();
    const out = renderMemory(r, NOW);
    expect(out.indexOf("summary 1")).toBeLessThan(out.indexOf("summary 2"));
    expect(r.memories[0]?.summary).toBe("summary 2");
  });

  it("each memory: span, turns, recall, session, fenced redacted summary", () => {
    const out = renderMemory(
      result({
        memories: [
          mem(1, {
            summary: "talked to dana@example.com about ```code```",
            sessionId: "s\nx",
            embedded: false,
            turnCount: 7,
          }),
        ],
      }),
      NOW,
    );
    expect(out).not.toContain("dana@example.com");
    expect(out).toContain("(an address)");
    expect(out).toContain("````");
    expect(out).toContain("`s x`");
    expect(out).toContain("7 turns");
    expect(out).toContain("cannot be recalled");
  });

  it("a memory whose turns share one time shows that time once", () => {
    const at = NOW - 2 * H;
    const out = renderMemory(
      result({ memories: [mem(1, { startedAt: at, endedAt: at, turnCount: 1 })] }),
      NOW,
    );
    expect(out).toContain("- 2h ago (2026-12-20T10:00:00.000Z) · 1 turn");
    expect(out).not.toContain(") to 2h ago");
  });

  it("a long summary is cut", () => {
    const out = renderMemory(
      result({ memories: [mem(1, { summary: `${"a".repeat(2_500)}TAIL` })] }),
      NOW,
    );
    expect(out).toContain("(cut)");
    expect(out).not.toContain("TAIL");
  });

  it("ids and the forget lines", () => {
    const out = renderMemory(result({ memories: [mem(1), mem(2, { id: "bad id; rm" })] }), NOW);
    expect(out).toContain("`mem_0000000000000001`");
    expect(out).toContain("id not shown");
    expect(out).not.toContain("bad id; rm");
    expect(out).toContain("nimbus memory forget <id>");
    expect(out).toContain("nimbus memory forget --all");
  });

  it("more than one page says how many are not shown", () => {
    const memories = Array.from({ length: 500 }, (_, i) => mem(i));
    const out = renderMemory(result({ memories, total: 900 }), NOW);
    expect(out).toContain("400 more not shown");
    expect(out).toContain("nimbus memory list");
  });

  it("nothing remembered", () => {
    expect(renderMemory(result({ memories: [] }), NOW)).toContain("Nothing is remembered.");
  });
  it("an address in a session id is not shown", () => {
    const out = renderMemory(
      result({ memories: [mem(1, { sessionId: "dana@example.com" })] }),
      NOW,
    );
    expect(out).not.toContain("dana@example.com");
  });

  it("an empty page with a total counts them as not shown", () => {
    const out = renderMemory(result({ memories: [], total: 3 }), NOW);
    expect(out).toContain("3 more not shown");
    expect(out).not.toContain("Nothing is remembered.");
  });
});
