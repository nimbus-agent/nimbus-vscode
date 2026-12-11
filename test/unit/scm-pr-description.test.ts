import { describe, expect, test } from "vitest";

import {
  buildPrDescriptionPrompt,
  type CommitWindow,
  commitWindow,
  draftText,
  PR_COMMITS_MAX,
  PR_COMMITS_MAX_CHARS,
  splitDraft,
  usesConventionalCommits,
} from "../../src/scm/pr-description.js";

// A right-to-left override, written as a code point so no bidi character sits in the source.
const RLO = String.fromCodePoint(0x202e);

const entry = (hash: string, message: string) => ({ hash, message });

describe("commitWindow", () => {
  test("the merge base among the entries means the host ignored the range: nothing sent", () => {
    expect(commitWindow([entry("h2", "feat: a"), entry("mb", "base")], "mb")).toEqual({
      messages: [],
      unavailable: true,
      note: "Commit messages unavailable with this Git extension.",
    });
  });

  test("more than the cap keeps the newest 50 and says so", () => {
    const entries = Array.from({ length: 51 }, (_, i) => entry(`h${i}`, `fix: ${i}`));
    const w = commitWindow(entries, "mb");
    expect(PR_COMMITS_MAX).toBe(50);
    expect(w.messages).toHaveLength(50);
    expect(w.messages[0]).toBe("fix: 0");
    expect(w.note).toBe("Older commits omitted (showing the latest 50).");
    expect(w.unavailable).toBe(false);
  });

  test("one long message is clamped to 2,000 characters", () => {
    const w = commitWindow([entry("h", "x".repeat(3000))], "mb");
    expect(w.messages[0]).toHaveLength(2000);
    expect(w.note).toBeUndefined();
  });

  test("the block stops at 12,000 characters and names the real count kept", () => {
    const entries = Array.from({ length: 10 }, (_, i) => entry(`h${i}`, String(i).repeat(2000)));
    const w = commitWindow(entries, "mb");
    expect(PR_COMMITS_MAX_CHARS).toBe(12_000);
    expect(w.messages).toHaveLength(6);
    expect(w.note).toBe("Older commits omitted (showing the latest 6).");
  });

  test("everything fits: no note", () => {
    expect(commitWindow([entry("h1", "feat: a")], "mb")).toEqual({
      messages: ["feat: a"],
      unavailable: false,
    });
  });
});

describe("usesConventionalCommits", () => {
  test("most human subjects conventional → true", () => {
    expect(
      usesConventionalCommits([
        "feat(x): a",
        "fix: b",
        "docs(y)!: c",
        "tidy up",
        "chore(release): 1.0",
      ]),
    ).toBe(true);
  });
  test("mostly plain → false; nothing → false", () => {
    expect(usesConventionalCommits(["Add a", "Fix b", "feat: c"])).toBe(false);
    expect(usesConventionalCommits([])).toBe(false);
  });
});

describe("buildPrDescriptionPrompt", () => {
  const commits: CommitWindow = { messages: ["feat: one", "has ``` inside"], unavailable: false };
  const base = {
    branch: "feat/x",
    base: "origin/main",
    diffBlock: "=== DIFF BLOCK ===",
    commits,
  };

  test("holds the branch, base, diff and every message inside a fence that cannot be closed", () => {
    const p = buildPrDescriptionPrompt(base);
    expect(p).toContain("feat/x");
    expect(p).toContain("origin/main");
    expect(p).toContain("=== DIFF BLOCK ===");
    expect(p).toContain("feat: one");
    expect(p).toContain("\n````\n");
  });

  test("branch and base are made header-safe", () => {
    const p = buildPrDescriptionPrompt({ ...base, branch: `feat/${RLO}evil` });
    expect(p).not.toContain(RLO);
  });

  test("the template appears only when given, fenced, without its path", () => {
    expect(buildPrDescriptionPrompt(base)).not.toContain("template");
    const p = buildPrDescriptionPrompt({ ...base, template: "## Summary\n```\n- [ ] item" });
    expect(p).toContain("## Summary");
    expect(p).toContain("- [ ] item");
    expect(p).toContain("\n````\n");
    expect(p).not.toContain("pull_request_template.md");
  });

  test("a commit note reaches the prompt", () => {
    const p = buildPrDescriptionPrompt({
      ...base,
      commits: {
        messages: [],
        unavailable: true,
        note: "Commit messages unavailable with this Git extension.",
      },
    });
    expect(p).toContain("Commit messages unavailable with this Git extension.");
  });

  test("asks for a Conventional Commit title only when the commits use that style", () => {
    expect(buildPrDescriptionPrompt(base)).not.toContain("Conventional Commit");
    const conv = buildPrDescriptionPrompt({
      ...base,
      commits: { messages: ["feat: a", "fix(b): c"], unavailable: false },
    });
    expect(conv).toContain("Conventional Commit");
  });
});

describe("splitDraft", () => {
  test("title, blank line, body", () => {
    expect(splitDraft("Add a thing\n\nIt does this.", "feat/x")).toEqual({
      title: "Add a thing",
      body: "It does this.",
    });
  });

  test("a single # or Title: is removed from the title", () => {
    expect(splitDraft("# Add a thing\n\nBody", "b")?.title).toBe("Add a thing");
    expect(splitDraft("Title: Add a thing\n\nBody", "b")?.title).toBe("Add a thing");
  });

  test("a preamble and an outer fence come off, an inner code block survives", () => {
    const reply =
      "Here's a PR description:\n\n```markdown\n# T\n\nBody with\n```ts\ncode\n```\n```";
    expect(splitDraft(reply, "b")).toEqual({ title: "T", body: "Body with\n```ts\ncode\n```" });
  });

  test("a reply opening with a ## heading gets the branch as its title and keeps the heading", () => {
    expect(splitDraft("## Summary\n\nDoes a thing.", "feat/add-thing")).toEqual({
      title: "Add thing",
      body: "## Summary\n\nDoes a thing.",
    });
  });

  test("nothing usable → undefined", () => {
    expect(splitDraft("   \n\n ", "b")).toBeUndefined();
  });

  test("a bare 'Title:' with no body is nothing usable", () => {
    expect(splitDraft("Title:", "feat/x")).toBeUndefined();
  });

  test("an empty title with a body takes the branch's words as its title", () => {
    expect(splitDraft("Title:\n\nDoes a thing.", "feat/add-thing")).toEqual({
      title: "Add thing",
      body: "Does a thing.",
    });
  });

  test("a branch with no words falls back to 'Update'", () => {
    expect(splitDraft("Title:\n\nDoes a thing.", "feat/--")).toEqual({
      title: "Update",
      body: "Does a thing.",
    });
    expect(splitDraft("## Summary", "---")).toEqual({ title: "Update", body: "## Summary" });
  });

  test("a lone fence line is not an enclosing fence and is kept as the title", () => {
    expect(splitDraft("```", "b")).toEqual({ title: "```", body: "" });
  });

  test("draftText re-joins, and a title-only draft is just the title", () => {
    expect(draftText({ title: "T", body: "B" })).toBe("T\n\nB");
    expect(draftText({ title: "T", body: "" })).toBe("T");
    expect(splitDraft(draftText({ title: "T", body: "B\n\nC" }), "b")).toEqual({
      title: "T",
      body: "B\n\nC",
    });
  });
});
