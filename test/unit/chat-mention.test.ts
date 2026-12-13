import { describe, expect, test } from "vitest";
import { findMentionQuery, rankFileCandidates } from "../../src/chat/mention.js";

describe("findMentionQuery", () => {
  test.each([
    ["@", 1, { start: 0, query: "" }],
    ["fix @src/ch", 11, { start: 4, query: "src/ch" }],
    ["a\n@foo", 6, { start: 2, query: "foo" }],
    ["me@example.com", 14, undefined],
    ["@foo bar", 8, undefined],
    ["@foo bar", 4, { start: 0, query: "foo" }],
    ["x @a", 3, { start: 2, query: "" }],
    ["", 0, undefined],
  ])("%j caret %i", (text, caret, want) => {
    expect(findMentionQuery(text, caret)).toEqual(want);
  });
});

describe("rankFileCandidates", () => {
  const paths = [
    "src/chat/attachments.ts",
    "test/unit/attach.test.ts",
    "src/mention.ts",
    "docs/ATTACH.md",
    "src/a/b/attachments.ts",
  ];
  test("all basename-prefix: ties by shorter path, case-insensitive", () => {
    expect(rankFileCandidates(paths, "Att", 8)).toEqual([
      "docs/ATTACH.md",
      "src/a/b/attachments.ts",
      "src/chat/attachments.ts",
      "test/unit/attach.test.ts",
    ]);
  });
  test("basename prefix beats basename substring beats path substring", () => {
    expect(
      rankFileCandidates(["x/chat-mention.ts", "mention/a.ts", "y/mention.ts"], "mention", 8),
    ).toEqual(["y/mention.ts", "x/chat-mention.ts", "mention/a.ts"]);
  });
  test("path substring matches last", () => {
    expect(rankFileCandidates(paths, "chat/", 8)).toEqual(["src/chat/attachments.ts"]);
  });
  test("empty query: active path first, then walk order, capped", () => {
    expect(rankFileCandidates(paths, "", 3, "src/mention.ts")).toEqual([
      "src/mention.ts",
      "src/chat/attachments.ts",
      "test/unit/attach.test.ts",
    ]);
  });
  test("active path not in list is ignored", () => {
    expect(rankFileCandidates(paths, "", 1, "nope.ts")).toEqual(["src/chat/attachments.ts"]);
  });
  test("limit applies", () => {
    expect(rankFileCandidates(paths, "a", 2)).toHaveLength(2);
  });
});
