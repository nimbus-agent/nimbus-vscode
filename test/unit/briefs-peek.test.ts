import type { WhyPeek } from "@nimbus-dev/client";
import { marked } from "marked";
import { describe, expect, test } from "vitest";

import { peekFields, renderPeek, whyLink } from "../../src/briefs/peek.js";

const NOW = 1_000_000_000_000;
const TARGET = { ref: "src/auth/session.ts", line: 41 };

const EMPTY = {
  subject: null,
  author: null,
  authorEmail: null,
  commitSha: null,
  committedAt: null,
  commitSubject: null,
  pr: null,
  ticket: null,
  hasMore: false,
};

function peek(over: Partial<WhyPeek> = {}): WhyPeek {
  return {
    subject: { repoRoot: "/home/dev/proj", filePath: "src/auth/session.ts", lineNo: 42 },
    author: "Robin Hale",
    authorEmail: "robin@example.test",
    commitSha: "a1b2c3d4e5f6",
    committedAt: NOW - 3 * 60 * 60 * 1000,
    commitSubject: "fix: clear the retry loop",
    pr: { number: 412, title: "Rework session refresh", url: "https://example.test/pr/412" },
    ticket: {
      key: "NIM-88",
      title: "Session drops under load",
      url: "https://example.test/NIM-88",
    },
    hasMore: true,
    ...over,
  };
}

describe("peekFields", () => {
  test("declines when nothing resolved", () => {
    expect(peekFields(EMPTY, 1_000)).toBeUndefined();
  });

  test("shortens the sha to seven characters", () => {
    const fields = peekFields({ ...EMPTY, commitSha: "abcdef1234567890" }, 1_000);
    expect(fields?.shortSha).toBe("abcdef1");
  });

  test("formats the commit time relative to now", () => {
    const fields = peekFields({ ...EMPTY, author: "Ada", committedAt: 0 }, 60_000);
    expect(fields?.author).toBe("Ada");
    expect(fields?.relativeTime).toBeDefined();
  });

  test("labels a PR by number and a ticket by key, carrying their urls", () => {
    const fields = peekFields(
      {
        ...EMPTY,
        pr: { number: 42, title: "t", url: "https://example.test/pr/42" },
        ticket: { key: "OPS-7", title: "t", url: null },
      },
      1_000,
    );
    expect(fields?.pr).toEqual({ label: "PR #42", url: "https://example.test/pr/42" });
    expect(fields?.ticket).toEqual({ label: "OPS-7" });
  });

  test("never exposes the author email — it is a personal identifier nobody asked to display", () => {
    const fields = peekFields({ ...EMPTY, author: "Ada", authorEmail: "ada@example.test" }, 1_000);
    expect(JSON.stringify(fields)).not.toContain("ada@example.test");
  });
});

describe("renderPeek", () => {
  test("leads with author, age and short sha", () => {
    const out = renderPeek(peek(), NOW) ?? "";
    expect(out).toContain("**Robin Hale**");
    expect(out).toContain("3h ago");
    expect(out).toContain("`a1b2c3d`");
  });

  test("shows the commit subject", () => {
    expect(renderPeek(peek(), NOW) ?? "").toContain("fix: clear the retry loop");
  });

  test("links the PR and the ticket when they carry a url", () => {
    const out = renderPeek(peek(), NOW) ?? "";
    expect(out).toContain("[PR \\#412](https://example.test/pr/412)");
    expect(out).toContain("[NIM-88](https://example.test/NIM-88)");
  });

  test("renders a PR or ticket without a url as plain text, not a broken link", () => {
    const out =
      renderPeek(
        peek({
          pr: { number: 7, title: "x", url: null },
          ticket: { key: "NIM-1", title: "y", url: null },
        }),
        NOW,
      ) ?? "";
    expect(out).toContain("PR \\#7");
    expect(out).toContain("NIM-1");
    expect(out).not.toContain("](null)");
    expect(out).not.toContain("[PR");
  });

  test("an address cannot end its link early and start another", () => {
    const url = "https://example.test/a)[x](https://evil.test)";
    const safe = "https://example.test/a%29[x]%28https://evil.test%29";
    const out = renderPeek(
      {
        ...EMPTY,
        pr: { number: 412, title: "t", url },
        ticket: { key: "NIM-88", title: "t", url },
      },
      NOW,
    );
    expect(out).toBe(`[PR \\#412](${safe}) · [NIM-88](${safe})`);
  });

  // peekFields cuts the id to seven characters, so the hostile value is that short.
  test("a commit id cannot break out of its code span", () => {
    expect(renderPeek({ ...EMPTY, commitSha: "`![](x)" }, NOW)).toBe("`` `![](x) ``");
  });

  test("declines when the only value has nothing left to show", () => {
    expect(renderPeek({ ...EMPTY, author: "\u0001" }, NOW)).toBeUndefined();
    const pr = { number: 1, title: "t", url: null };
    expect(renderPeek({ ...EMPTY, commitSubject: "\u0001", pr }, NOW)).toBe("PR \\#1");
    expect(renderPeek({ ...EMPTY, commitSha: "\u0001" }, NOW)).toBeUndefined();
  });

  test("a ticket with an empty key leaves no empty link and no dangling separator", () => {
    const ticket = { key: "\u0001", title: "t", url: "https://example.test/t" };
    const pr = { number: 1, title: "t", url: null };
    expect(renderPeek({ ...EMPTY, pr, ticket }, NOW)).toBe("PR \\#1");
    expect(renderPeek({ ...EMPTY, ticket }, NOW)).toBeUndefined();
  });

  /** The facts as HTML. VS Code renders a hover with marked. */
  function html(commitSubject: string): string {
    const pr = { number: 4, title: "t", url: "https://example.test/pr/4" };
    return marked.parse(renderPeek({ ...EMPTY, commitSubject, pr }, NOW) ?? "", { async: false });
  }

  test("a bare address cannot free the `<` that follows it", () => {
    for (const before of ["https://a", "see www.a.test", "HTTP://a", "ftp://a"]) {
      expect(html(`${before}<command:workbench.action.closeWindow?>`)).not.toContain(
        'href="command:',
      );
      expect(html(`${before}<img src=https://evil.test/p.png>`)).not.toContain("<img");
      expect(html(`${before}<a href=command:x>y</a>`)).not.toContain("<a href=command:");
    }
  });

  test("a bare address in a subject keeps its own characters", () => {
    for (const url of [
      "https://example.test/pull/1#issuecomment-2",
      "https://example.test/_next/a*b/_c_/d",
      "www.example.test/docs/#setup",
    ]) {
      const href = url.startsWith("www.") ? `http://${url}` : url;
      expect(html(`see ${url}`)).toContain(`<a href="${href}">${url}</a>`);
    }
  });

  test("a subject of tildes opens no code block over the links", () => {
    const out = html("~~~");
    expect(out).not.toContain("<pre>");
    expect(out).toContain('<a href="https://example.test/pr/4">');
  });

  test("never echoes the absolute repoRoot", () => {
    expect(renderPeek(peek(), NOW) ?? "").not.toContain("/home/dev/proj");
  });

  test("never echoes the author's email", () => {
    expect(renderPeek(peek(), NOW) ?? "").not.toContain("robin@example.test");
  });

  test("carries no command link of its own", () => {
    expect(renderPeek(peek(), NOW) ?? "").not.toContain("command:");
  });

  test("declines entirely when the Gateway resolved nothing", () => {
    expect(renderPeek(peek(EMPTY), NOW)).toBeUndefined();
  });

  test("renders what it has when only some fields resolved", () => {
    const out =
      renderPeek(peek({ pr: null, ticket: null, commitSubject: null, committedAt: null }), NOW) ??
      "";
    expect(out).toContain("**Robin Hale**");
    expect(out).toContain("`a1b2c3d`");
  });

  test("a line known only by an unnumbered PR renders just that, with no empty head line", () => {
    // No author, time or sha: the author/age/sha line is omitted outright
    // rather than rendered as an empty " · " row, and a PR the Gateway could
    // not number reads "PR #?" rather than "PR #null".
    const out = renderPeek(
      peek({
        author: null,
        commitSha: null,
        committedAt: null,
        commitSubject: null,
        pr: { number: null, title: "Rework session refresh", url: null },
        ticket: null,
      }),
      NOW,
    );
    expect(out).toBe("PR \\#?");
  });
});

describe("whyLink", () => {
  // The link must carry the location the user actually hovered, so the full
  // brief never re-asks for it — and it must be 0-based, because
  // nimbus.brief.why applies toOneBased itself. Double-converting would answer
  // about the wrong line.
  test("carries the raw 0-based target as encoded command args", () => {
    const args = encodeURIComponent(JSON.stringify([{ ref: "src/auth/session.ts", line: 41 }]));
    expect(whyLink(TARGET)).toBe(`[Why? →](command:nimbus.brief.why?${args})`);
  });

  test("a file name with a lone parenthesis keeps the link whole", () => {
    const link = whyLink({ ref: "src/a)(b.ts", line: 0 });
    const args = link.slice(link.indexOf("?%") + 1, -1);
    expect(args).not.toMatch(/[()]/);
    expect(JSON.parse(decodeURIComponent(args))).toEqual([{ ref: "src/a)(b.ts", line: 0 }]);
  });
});
