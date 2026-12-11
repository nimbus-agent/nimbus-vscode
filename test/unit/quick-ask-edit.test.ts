import { describe, expect, test } from "vitest";
import { splitFirstFence } from "../../src/quick-ask-edit.js";

describe("splitFirstFence", () => {
  test("no fence is no block", () => {
    expect(splitFirstFence("just prose")).toBeUndefined();
  });

  test("an unclosed fence is no block", () => {
    expect(splitFirstFence("```ts\nx")).toBeUndefined();
  });

  test("a mid-line triple backtick is not an opener", () => {
    expect(splitFirstFence("use ```x``` here")).toBeUndefined();
  });

  test("splits the code from the prose around it", () => {
    expect(splitFirstFence("Here:\n```ts\nconst a = 1;\n```\nBecause.")).toEqual({
      code: "const a = 1;",
      prose: "Here:\nBecause.",
    });
  });

  test("a longer fence holds a shorter one", () => {
    expect(splitFirstFence("````md\n```js\nx\n```\n````")?.code).toBe("```js\nx\n```");
  });

  test("CRLF inside the code becomes LF", () => {
    expect(splitFirstFence("```\r\na\r\nb\r\n```")?.code).toBe("a\nb");
  });

  test("drops trailing blank lines", () => {
    expect(splitFirstFence("```\na\n\n\n```")?.code).toBe("a");
  });

  test("a reply that is only the block has empty prose", () => {
    expect(splitFirstFence("```\na\n```")?.prose).toBe("");
  });
});
