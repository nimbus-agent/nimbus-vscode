import type { ToolCallLogEntry } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";

import {
  isTruncatedSentinel,
  mentionsFile,
  noMatchMessage,
  renderToolCalls,
  type ToolCallScope,
  toolCallsTitle,
} from "../../src/audit/tool-calls.js";

function call(over: Partial<ToolCallLogEntry> = {}): ToolCallLogEntry {
  return {
    id: 1,
    sessionId: "abcdefghijklmnop",
    toolId: "fs.read",
    service: "filesystem",
    calledAt: Date.UTC(2026, 11, 13, 10, 0),
    durationMs: 12,
    resultEnvelope: "ok",
    status: "ok",
    params: { path: "src/a.ts" },
    ...over,
  };
}

const sessionScope: ToolCallScope = { kind: "session", sessionId: "abcdefghijklmnop" };
const fileScope: ToolCallScope = { kind: "file", relative: "src/a.ts", basename: "a.ts" };
const recentScope: ToolCallScope = { kind: "recent" };

describe("isTruncatedSentinel", () => {
  it("accepts only { truncated: true }", () => {
    expect(isTruncatedSentinel({ truncated: true })).toBe(true);
    expect(isTruncatedSentinel({ truncated: true, path: "x" })).toBe(false);
    expect(isTruncatedSentinel({ truncated: false })).toBe(false);
    expect(isTruncatedSentinel(null)).toBe(false);
    expect(isTruncatedSentinel([])).toBe(false);
  });
});

describe("mentionsFile", () => {
  const paths = { relative: "src/a.ts", absolute: "C:\\repo\\src\\a.ts" };
  it("matches an absolute Windows path inside an array", () => {
    expect(mentionsFile({ args: ["C:\\repo\\src\\a.ts"] }, paths, false)).toBe(true);
  });
  it("matches a relative path inside nested text", () => {
    expect(mentionsFile({ p: { q: "see src/a.ts" } }, paths, false)).toBe(true);
  });
  it("honours case sensitivity", () => {
    expect(mentionsFile({ p: "SRC/A.TS" }, paths, true)).toBe(true);
    expect(mentionsFile({ p: "SRC/A.TS" }, paths, false)).toBe(false);
  });
  it("does not match a basename alone", () => {
    expect(mentionsFile({ p: "a.ts" }, paths, true)).toBe(false);
  });
  it("does not match null or non-strings", () => {
    expect(mentionsFile(null, paths, false)).toBe(false);
    expect(mentionsFile({ n: 5 }, paths, false)).toBe(false);
  });
  it("stops at depth 32", () => {
    let deep: unknown = "src/a.ts";
    for (let i = 0; i < 40; i++) deep = [deep];
    expect(mentionsFile(deep, paths, false)).toBe(false);
    let shallow: unknown = "src/a.ts";
    for (let i = 0; i < 10; i++) shallow = [shallow];
    expect(mentionsFile(shallow, paths, false)).toBe(true);
  });
});

describe("toolCallsTitle", () => {
  it("sanitises the file basename", () => {
    expect(toolCallsTitle({ kind: "file", relative: "x", basename: "a?b#c.ts" })).toBe(
      "Tool calls — a_b_c.ts.md",
    );
  });
  it("names session and recent scopes", () => {
    expect(toolCallsTitle(sessionScope)).toBe("Tool calls — session abcdefgh.md");
    expect(toolCallsTitle(recentScope)).toBe("Tool calls — recent.md");
  });
  it("replaces slashes, percent and controls", () => {
    expect(toolCallsTitle({ kind: "file", relative: "x", basename: "a/b\\c%d\ne" })).toBe(
      "Tool calls — a_b_c_d_e.md",
    );
  });
});

describe("renderToolCalls", () => {
  const base = { readAt: Date.UTC(2026, 11, 13, 12, 0), capHit: false, unmatchable: 0 };

  it("renders newest first from oldest-first input", () => {
    const md = renderToolCalls({
      ...base,
      scope: recentScope,
      timeZoneOffsetMin: 0,
      calls: [call({ id: 1, toolId: "first" }), call({ id: 2, toolId: "second" })],
    });
    expect(md.indexOf("### second")).toBeGreaterThan(-1);
    expect(md.indexOf("### second")).toBeLessThan(md.indexOf("### first"));
    expect(md).toContain("### second · ok · 2026-12-13 10:00");
    expect(md).toContain("filesystem · 12 ms · session abcdefgh");
    expect(md).toContain(
      "Parameters are shown as the Gateway recorded them, after its own redaction.",
    );
  });

  it("keeps a hostile toolId inside its heading line", () => {
    const md = renderToolCalls({
      ...base,
      scope: recentScope,
      calls: [call({ toolId: "x\n# y" })],
    });
    const heading = md.split("\n").find((l) => l.startsWith("### "));
    expect(heading).toContain("x \\# y");
    expect(md.split("\n").some((l) => l.startsWith("# y"))).toBe(false);
  });

  it("uses a longer fence when params contain backticks", () => {
    const md = renderToolCalls({
      ...base,
      scope: recentScope,
      calls: [call({ params: { t: "```js\nx\n```" } })],
    });
    expect(md).toContain("````json");
  });

  it("states the sentinel and null params", () => {
    const md = renderToolCalls({
      ...base,
      scope: recentScope,
      calls: [call({ params: { truncated: true } }), call({ params: null })],
    });
    expect(md).toContain("the Gateway kept no parameters for this call (too large)");
    expect(md).toContain("no parameters recorded");
  });

  it("shows params that merely have a truncated field", () => {
    const md = renderToolCalls({
      ...base,
      scope: recentScope,
      calls: [call({ params: { truncated: true, path: "p" } })],
    });
    expect(md).not.toContain("kept no parameters");
    expect(md).toContain('"path": "p"');
  });

  it("clamps a long result envelope with a note", () => {
    const md = renderToolCalls({
      ...base,
      scope: recentScope,
      calls: [call({ resultEnvelope: "z".repeat(5000) })],
    });
    expect(md).toContain("z".repeat(2000));
    expect(md).not.toContain("z".repeat(2001));
    expect(md).toContain("clamped");
  });

  it("clamps long params with a note", () => {
    const md = renderToolCalls({
      ...base,
      scope: recentScope,
      calls: [call({ params: { big: "q".repeat(9000) } })],
    });
    expect(md).not.toContain("q".repeat(4001));
    expect(md).toContain("clamped");
  });

  it("words the file scope as a text match", () => {
    const md = renderToolCalls({ ...base, scope: fileScope, calls: [call()] });
    expect(md).toContain("`src/a.ts`");
    expect(md).toContain("a text match, not a Gateway filter");
  });

  it("adds the session cap note when capHit", () => {
    const md = renderToolCalls({ ...base, scope: sessionScope, capHit: true, calls: [call()] });
    expect(md).toContain("Showing the newest 500 calls; the Gateway holds more.");
  });

  it("adds the file cap note and unmatchable count", () => {
    const md = renderToolCalls({
      ...base,
      scope: fileScope,
      capHit: true,
      unmatchable: 4,
      calls: [call()],
    });
    expect(md).toContain(
      "The scan stopped at 2,000 calls; older calls in the window were not checked.",
    );
    expect(md).toContain("4 calls had no recorded parameters and could not be matched.");
  });

  it("omits the unmatchable sentence when zero", () => {
    const md = renderToolCalls({ ...base, scope: fileScope, calls: [call()] });
    expect(md).not.toContain("could not be matched");
  });
});

describe("noMatchMessage", () => {
  it("covers session and recent", () => {
    expect(noMatchMessage(sessionScope, 0, false)).toBe(
      "Nimbus: no tool calls recorded for this session.",
    );
    expect(noMatchMessage(recentScope, 0, false)).toBe("Nimbus: no tool calls recorded.");
  });
  it("lists both file qualifiers", () => {
    expect(noMatchMessage(fileScope, 3, true)).toBe(
      "Nimbus: no calls in the last 7 days mention this file (3 had no recorded parameters; the scan stopped at 2,000 calls).",
    );
  });
  it("omits qualifiers when there are none", () => {
    expect(noMatchMessage(fileScope, 0, false)).toBe(
      "Nimbus: no calls in the last 7 days mention this file.",
    );
  });
});
