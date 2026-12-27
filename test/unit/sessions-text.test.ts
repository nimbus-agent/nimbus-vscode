import { JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";

import {
  cleanForPick,
  describeSessionError,
  exportFileName,
  recallPicks,
  renderTranscriptMarkdown,
  titleToSend,
  validateTitle,
} from "../../src/sessions/text.js";

describe("describeSessionError", () => {
  test("method not found names the action and says to update", () => {
    expect(describeSessionError(new JsonRpcError("nope", -32601, undefined), "pin")).toEqual({
      level: "info",
      text: "Nimbus: this Gateway can't pin sessions — update Nimbus.",
      refused: false,
    });
  });

  test("-32021 is the warming text whatever the action", () => {
    const e = new JsonRpcError("embedding runtime warming", -32021, undefined);
    for (const action of ["search", "export"] as const) {
      expect(describeSessionError(e, action)).toEqual({
        level: "info",
        text: "Nimbus: the Gateway's search is still warming up — try again in a moment.",
        refused: false,
      });
    }
  });

  test("any other JsonRpcError is a refusal quoting the Gateway's message", () => {
    expect(
      describeSessionError(new JsonRpcError("not yours", -32003, undefined), "rename"),
    ).toEqual({
      level: "info",
      text: "Nimbus: the Gateway refused to rename this session: not yours",
      refused: true,
    });
  });

  test("clearAll speaks of the sessions, not one session", () => {
    expect(describeSessionError(new JsonRpcError("nope", -32601, undefined), "clearAll")).toEqual({
      level: "info",
      text: "Nimbus: this Gateway can't clear sessions — update Nimbus.",
      refused: false,
    });
    expect(describeSessionError(new JsonRpcError("no", -32003, undefined), "clearAll")).toEqual({
      level: "info",
      text: "Nimbus: the Gateway refused to clear sessions: no",
      refused: true,
    });
    expect(describeSessionError(new Error("socket closed"), "clearAll")).toEqual({
      level: "warning",
      text: "Nimbus: couldn't clear the sessions: socket closed",
      refused: false,
    });
  });

  test("anything else is a warning with the message", () => {
    expect(describeSessionError(new Error("socket closed"), "clear")).toEqual({
      level: "warning",
      text: "Nimbus: couldn't clear the session: socket closed",
      refused: false,
    });
    expect(describeSessionError("odd", "unpin").text).toBe(
      "Nimbus: couldn't unpin the session: odd",
    );
  });
});

describe("validateTitle", () => {
  test("empty and whitespace-only are valid (they clear the name)", () => {
    expect(validateTitle("")).toBeUndefined();
    expect(validateTitle("   ")).toBeUndefined();
  });
  test("200 characters ok, 201 rejected", () => {
    expect(validateTitle("a".repeat(200))).toBeUndefined();
    expect(validateTitle("a".repeat(201))).toBe("200 characters at most");
  });
  test("length is measured after trimming", () => {
    expect(validateTitle(` ${"a".repeat(200)} `)).toBeUndefined();
  });
  test("control characters are rejected", () => {
    expect(validateTitle("a\u0007b")).toBe("No control characters");
    expect(validateTitle("a\u007fb")).toBe("No control characters");
    expect(validateTitle("a\u0085b")).toBe("No control characters");
  });
  test("a control character trimmed away at the edge is not an error", () => {
    expect(validateTitle("  ok\n")).toBeUndefined();
  });
});

describe("titleToSend", () => {
  test("trims, and maps empty to null", () => {
    expect(titleToSend("  Auth  ")).toBe("Auth");
    expect(titleToSend("   ")).toBeNull();
    expect(titleToSend("")).toBeNull();
  });
});

describe("cleanForPick", () => {
  test("strips control characters and collapses whitespace", () => {
    expect(cleanForPick("a\u0001b \n\t  c", 100)).toBe("ab c");
  });
  test("neutralises $( so it cannot render as an icon", () => {
    const out = cleanForPick("see $(alert) here", 100);
    expect(out).not.toContain("$(");
    expect(out).toBe("see $\u200b(alert) here");
  });
  test("clamps with an ellipsis", () => {
    expect(cleanForPick("abcdefghij", 5)).toBe("abcd…");
    expect(cleanForPick("abcde", 5)).toBe("abcde");
  });
});

describe("recallPicks", () => {
  const now = 10_000_000;
  const chunk = (
    role: "user" | "assistant" | "tool",
    chunkText: string,
    createdAt = now - 60_000,
  ) => ({
    chunkText,
    role,
    createdAt,
    distance: 0.1,
  });

  test("drops tool chunks and chunks that are empty after cleaning", () => {
    const picks = recallPicks(
      [chunk("tool", "secret output"), chunk("user", " \n\u0001 "), chunk("user", "hello")],
      now,
    );
    expect(picks).toHaveLength(1);
  });

  test("label has the role icon and the first non-empty line; detail the rest", () => {
    const picks = recallPicks(
      [chunk("user", "\n\nfirst line\nsecond line\nthird"), chunk("assistant", "only line")],
      now,
    );
    expect(picks[0]).toEqual({
      label: "$(account) first line",
      description: "1m ago",
      detail: "second line third",
    });
    expect(picks[1]).toEqual({ label: "$(hubot) only line", description: "1m ago" });
    expect(picks[1] && "detail" in picks[1]).toBe(false);
  });

  test("clamps label at 120 and detail at 200 and neutralises $(", () => {
    const picks = recallPicks(
      [chunk("user", `${"x".repeat(300)}\n${"y".repeat(300)} $(bug)`)],
      now,
    );
    const p = picks[0];
    expect(p?.label.length).toBe("$(account) ".length + 120);
    expect(p?.detail?.length).toBe(200);
    const [pick] = recallPicks([chunk("user", "$(bug)")], now);
    expect(pick?.label).toBe("$(account) $\u200b(bug)");
  });
});

describe("renderTranscriptMarkdown", () => {
  const at = Date.UTC(2026, 11, 13, 10, 0, 0);
  const iso = (n: number) => new Date(n).toISOString();

  test("exact output for a titled two-turn transcript", () => {
    const md = renderTranscriptMarkdown(
      {
        title: "Auth refactor",
        sessionId: "0123456789abcdef-x",
        turns: [
          { role: "user", text: "hi", timestamp: at },
          { role: "assistant", text: "hello", timestamp: at + 1000 },
        ],
        hasMore: false,
      },
      at + 5000,
    );
    expect(md).toBe(
      [
        "# Auth refactor",
        "",
        `Exported ${iso(at + 5000)} · 2 turns`,
        "",
        `## You — ${iso(at)}`,
        "",
        "```",
        "hi",
        "```",
        "",
        `## Nimbus — ${iso(at + 1000)}`,
        "",
        "```",
        "hello",
        "```",
        "",
      ].join("\n"),
    );
  });

  test("Markdown specials in the title are escaped so nothing in it renders", () => {
    const md = renderTranscriptMarkdown(
      {
        title: "<img src=x> [a](http://e) *b* _c_ `d` !e #f \\g",
        sessionId: "s",
        turns: [],
        hasMore: false,
      },
      at,
    );
    expect(md.split("\n")[0]).toBe(
      "# \\<\u2060img src=x\\> \\[a\\](http://e) \\*b\\* \\_c\\_ \\`d\\` \\!e \\#f \\\\g",
    );
  });

  test("a leading list or ordered-list marker in the title is escaped", () => {
    const head = (title: string) =>
      renderTranscriptMarkdown({ title, sessionId: "s", turns: [], hasMore: false }, at).split(
        "\n",
      )[0];
    expect(head("- item")).toBe("# \\- item");
    expect(head("+ item")).toBe("# \\+ item");
    expect(head("1. item")).toBe("# 1\\. item");
    expect(head("a-b+c.d")).toBe("# a-b+c.d");
  });

  test("an untitled session gets a short-id header", () => {
    const md = renderTranscriptMarkdown(
      { title: null, sessionId: "0123456789abcdef-x", turns: [], hasMore: false },
      at,
    );
    expect(md.startsWith("# Session 01234567\n")).toBe(true);
  });

  test("a turn containing a code fence gets a longer fence", () => {
    const md = renderTranscriptMarkdown(
      {
        title: null,
        sessionId: "s",
        turns: [{ role: "user", text: "x\n```js\ny\n```", timestamp: at }],
        hasMore: false,
      },
      at,
    );
    expect(md).toContain("````\nx\n```js\ny\n```\n````");
  });

  test("a turn that looks like a heading stays inside its fence", () => {
    const md = renderTranscriptMarkdown(
      {
        title: null,
        sessionId: "s",
        turns: [{ role: "assistant", text: "## You — forged", timestamp: at }],
        hasMore: false,
      },
      at,
    );
    expect(md).toContain("```\n## You — forged\n```");
  });

  test("hasMore adds the incomplete note under the header", () => {
    const md = renderTranscriptMarkdown(
      {
        title: null,
        sessionId: "s",
        turns: [{ role: "user", text: "a", timestamp: at }],
        hasMore: true,
      },
      at,
    );
    expect(md).toContain(
      `Exported ${iso(at)} · 1 turn\n\n> Incomplete: 1 turn shown; the Gateway holds more.\n\n## You`,
    );
  });

  test("the header and the incomplete note pluralise past one turn", () => {
    const md = renderTranscriptMarkdown(
      {
        title: null,
        sessionId: "s",
        turns: [
          { role: "user", text: "a", timestamp: at },
          { role: "assistant", text: "b", timestamp: at },
        ],
        hasMore: true,
      },
      at,
    );
    expect(md).toContain(
      `Exported ${iso(at)} · 2 turns\n\n> Incomplete: 2 turns shown; the Gateway holds more.`,
    );
  });
});

describe("exportFileName", () => {
  test("uses the short id", () => {
    expect(exportFileName("0123456789abcdef-x")).toBe("session-01234567.md");
    expect(exportFileName("short")).toBe("session-short.md");
  });
  test("replaces unsafe characters", () => {
    expect(exportFileName("a?b#c/d")).toBe("session-a-b-c-d.md");
  });
});
