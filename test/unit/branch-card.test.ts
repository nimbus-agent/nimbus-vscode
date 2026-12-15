import type { ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";
import {
  type CardInput,
  commandArg,
  conversationDocument,
  forgeLabel,
  HOVER_COMMANDS,
  renderCard,
  stepAnchor,
} from "../../src/branch/card.js";
import type { ReviewThread } from "../../src/branch/threads.js";

const NOW = 1_700_000_000_000;
const THREE_H = NOW - 3 * 3600_000;

function entry(over: Partial<ReviewEntry>): ReviewEntry {
  return {
    id: "c1",
    authorName: "bob",
    body: "please rename",
    modifiedAt: THREE_H,
    url: null,
    path: "src/auth/login.ts",
    line: 42,
    inReplyTo: null,
    ...over,
  } as ReviewEntry;
}

function thread(over: Partial<ReviewThread> = {}, root: Partial<ReviewEntry> = {}): ReviewThread {
  return {
    key: "c1",
    root: entry(root),
    replies: [],
    path: "src/auth/login.ts",
    line: 42,
    lastActivityAt: THREE_H,
    ...over,
  };
}

function input(over: Partial<CardInput> = {}): CardInput {
  return {
    thread: thread(),
    position: 2,
    count: 5,
    state: "open",
    now: NOW,
    service: "github",
    drift: false,
    hasUrl: true,
    canFix: true,
    ...over,
  };
}

describe("stepAnchor", () => {
  const root = process.platform === "win32" ? "C:\\repo" : "/repo";
  test("line, file, conversation and refused paths", () => {
    const line = stepAnchor(root, thread());
    expect(line.kind).toBe("line");
    if (line.kind === "line") expect(line.line).toBe(42);
    expect(stepAnchor(root, thread({ line: null })).kind).toBe("file");
    expect(stepAnchor(root, thread({ path: null, line: null }))).toEqual({
      kind: "none",
      reason: "conversation",
    });
    expect(stepAnchor(root, thread({ path: "../x" }))).toEqual({
      kind: "none",
      reason: "refused-path",
    });
    expect(stepAnchor(root, thread({ path: "/etc/x" }))).toEqual({
      kind: "none",
      reason: "refused-path",
    });
  });
});

describe("forgeLabel", () => {
  test("names known forges and falls back", () => {
    expect(forgeLabel("github")).toBe("GitHub");
    expect(forgeLabel("gitlab")).toBe("GitLab");
    expect(forgeLabel("bitbucket")).toBe("Bitbucket");
    expect(forgeLabel("gitea")).toBe("the forge");
  });
});

describe("commandArg", () => {
  test("escapes parentheses so a key cannot close the link", () => {
    const arg = commandArg("a)](b(");
    expect(arg).not.toMatch(/[()]/);
    expect(arg).toContain("%29");
    expect(arg).toContain("%28");
  });
  test("round-trips a hostile key with parentheses back to [key]", () => {
    const k = "a)](command:workbench.action.terminal.new)(b";
    expect(JSON.parse(decodeURIComponent(commandArg(k)))).toEqual([k]);
  });
});

describe("renderCard header", () => {
  test("line-anchored thread", () => {
    expect(renderCard(input()).text[0]).toBe(
      "bob · 3h ago · src/auth/login.ts L42 · comment 2 of 5",
    );
  });
  test("conversation thread", () => {
    const t = thread({ path: null, line: null }, { path: null, line: null });
    expect(renderCard(input({ thread: t })).text[0]).toBe("bob · 3h ago · comment 2 of 5");
  });
  test("file-level thread has no line", () => {
    const t = thread({ line: null });
    expect(renderCard(input({ thread: t })).text[0]).toBe(
      "bob · 3h ago · src/auth/login.ts · comment 2 of 5",
    );
  });
  test("null author and body fall back, on root and replies", () => {
    const t = thread(
      { replies: [entry({ id: "c2", authorName: null, body: null })] },
      { authorName: null, body: null },
    );
    const { text } = renderCard(input({ thread: t }));
    expect(text[0]).toContain("A reviewer ·");
    expect(text[1]).toBe("(no text)");
    expect(text[2]).toBe("↳ a reviewer: (no text)");
  });
  test("reply keeps newlines", () => {
    const t = thread({ replies: [entry({ id: "c2", body: "a\nb" })] });
    expect(renderCard(input({ thread: t })).text[2]).toBe("↳ bob: a\nb");
  });
});

describe("renderCard trust boundary", () => {
  const evil = "[x](command:workbench.action.terminal.new)";
  test("a hostile body stays in text and never reaches actions", () => {
    const t = thread({ replies: [entry({ id: "c2", body: evil })] }, { body: evil });
    const c = renderCard(input({ thread: t }));
    expect(c.text[1]).toBe(evil);
    expect(c.text[2]).toContain(evil);
    expect(c.actions).not.toContain("terminal");
  });
  test("hostile author and path stay out of actions", () => {
    const t = thread({ path: "p)(command:evil" }, { authorName: "command:evil" });
    expect(renderCard(input({ thread: t })).actions).not.toContain("evil");
  });
  test("a hostile key cannot add or close a link", () => {
    const key = "a)](command:workbench.action.terminal.new)";
    const c = renderCard(input({ thread: thread({ key }) }));
    const ids = [...c.actions.matchAll(/command:([^?)\s]+)/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(HOVER_COMMANDS).toContain(id);
    expect(c.actions).not.toContain("command:workbench");
    // every link is "[label](command:id" + optional "?arg" + ")": exactly one ")" per link
    const links = c.actions.split(" · ");
    for (const l of links) expect(l.match(/\)/g)?.length).toBe(1);
  });
});

describe("renderCard states and actions", () => {
  test("reopened, handled and drift lines", () => {
    expect(renderCard(input({ state: "reopened" })).text).toContain(
      "New reply since you handled it.",
    );
    expect(renderCard(input({ state: "handled" })).text).toContain(
      "Handled (only on this machine).",
    );
    expect(renderCard(input({ drift: true })).text).toContain(
      "Line is from the PR's version; it may have moved.",
    );
    expect(renderCard(input()).text).toHaveLength(2);
  });
  test("mark label follows state; Open on needs a URL", () => {
    const open = renderCard(input());
    expect(open.actions).toContain("[Mark handled](command:nimbus.branch.markHandled?");
    expect(open.actions).toContain("[Open on GitHub](command:nimbus.branch.openOnForge?");
    expect(open.actions).toContain("[← Previous](command:nimbus.branch.previousComment)");
    expect(open.actions).toContain("[Next →](command:nimbus.branch.nextComment)");
    const handled = renderCard(input({ state: "handled", hasUrl: false }));
    expect(handled.actions).toContain("[Mark unhandled](command:nimbus.branch.markUnhandled?");
    expect(handled.actions).not.toContain("Open on");
  });
  test("a line thread leads with Suggest a fix and Draft reply, each carrying the key", () => {
    const c = renderCard(input());
    const arg = commandArg("c1");
    expect(
      c.actions.startsWith(
        `[Suggest a fix](command:nimbus.branch.suggestFix?${arg}) · [Draft reply](command:nimbus.branch.draftReply?${arg}) · [Mark handled]`,
      ),
    ).toBe(true);
  });
  test("without a code anchor there is no Suggest a fix", () => {
    const c = renderCard(input({ canFix: false }));
    expect(c.actions.startsWith("[Draft reply](command:nimbus.branch.draftReply?")).toBe(true);
    expect(c.actions).not.toContain("Suggest a fix");
  });
  test("the hover trusts exactly the walkthrough's seven commands", () => {
    expect([...HOVER_COMMANDS].sort()).toEqual(
      [
        "nimbus.branch.suggestFix",
        "nimbus.branch.draftReply",
        "nimbus.branch.markHandled",
        "nimbus.branch.markUnhandled",
        "nimbus.branch.openOnForge",
        "nimbus.branch.previousComment",
        "nimbus.branch.nextComment",
      ].sort(),
    );
  });
  test("a reopened thread offers Mark handled, not Mark unhandled", () => {
    const reopened = renderCard(input({ state: "reopened" }));
    expect(reopened.actions).toContain("[Mark handled](command:nimbus.branch.markHandled?");
    expect(reopened.actions).not.toContain("Mark unhandled");
  });
});

describe("conversationDocument", () => {
  test("title then text blocks separated by blank lines", () => {
    const doc = conversationDocument(input());
    expect(doc.startsWith("# Review thread on GitHub\n\n")).toBe(true);
    expect(doc).toContain("\n\nplease rename");
  });
});

describe("renderCard author names", () => {
  test.each([
    ["an address", "dana@acme.com"],
    ["an address split by an invisible character", "dana@\u200Bacme.com"],
  ])("never shows %s, on the root or a reply", (_label, name) => {
    const t = thread({ replies: [entry({ id: "c2", authorName: name })] }, { authorName: name });
    const { text } = renderCard(input({ thread: t }));
    expect(text.join("\n")).not.toMatch(/acme/i);
    expect(text[0]).toMatch(/^A reviewer \u00B7/);
    expect(text[2]).toMatch(/^\u21B3 a reviewer: /);
  });
  test("a null name reads the same way", () => {
    const { text } = renderCard(input({ thread: thread({}, { authorName: null }) }));
    expect(text[0]).toMatch(/^A reviewer \u00B7/);
  });
});
