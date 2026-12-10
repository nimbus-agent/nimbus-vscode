import { describe, expect, test } from "vitest";

import {
  blameSection,
  type ContextClientLike,
  type SignalDeps,
} from "../../src/context/signals.js";
import { buildSnapshot } from "../../src/context/snapshot.js";

const editor = {
  path: "src/a.ts",
  scheme: "file",
  languageId: "typescript",
  line: 41,
  selection: "",
  isDirty: false,
};

const PEEK = {
  subject: null,
  author: "Ada",
  authorEmail: "ada@example.test",
  commitSha: "abcdef1234567890",
  committedAt: 0,
  commitSubject: "fix: the thing",
  pr: { number: 42, title: "t", url: "https://example.test/pr/42" },
  ticket: null,
  hasMore: false,
};

function deps(client: ContextClientLike | undefined): SignalDeps {
  return {
    client: () => client,
    now: () => 60_000,
    searchLimit: () => 20,
    connectorHealth: () => ({ count: 0, names: [] }),
  };
}

const stub = (peek: unknown): ContextClientLike => ({
  agentsWhyPeek: async () => peek as Awaited<ReturnType<ContextClientLike["agentsWhyPeek"]>>,
  searchRanked: async () => [],
});

describe("blameSection", () => {
  test("renders author, subject and PR for the cursor line", async () => {
    const section = await blameSection(buildSnapshot({ generation: 1, editor }), deps(stub(PEEK)));
    const labels = section.rows.map((r) => r.label);
    expect(labels.some((l) => l.includes("Ada"))).toBe(true);
    expect(labels).toContain("fix: the thing");
    expect(labels).toContain("PR #42");
  });

  test("the PR and ticket rows open their links; author and commit rows do not act", async () => {
    const peek = {
      ...PEEK,
      pr: { number: 42, title: "t", url: "https://github.com/o/r/pull/42" },
      ticket: { key: "ABC-1", url: "https://jira.example/browse/ABC-1" },
    };
    const rows = (await blameSection(buildSnapshot({ generation: 3, editor }), deps(stub(peek))))
      .rows;
    const byLabel = (l: string) => rows.find((r) => r.label === l);
    expect(byLabel("PR #42")?.action).toEqual({
      kind: "url",
      url: "https://github.com/o/r/pull/42",
    });
    expect(byLabel("ABC-1")?.action).toEqual({
      kind: "url",
      url: "https://jira.example/browse/ABC-1",
    });
    expect(byLabel("fix: the thing")?.action).toBeUndefined();
    expect(rows[0]?.action).toBeUndefined();
  });

  test("a link that is not http(s) leaves its row plain", async () => {
    const peek = { ...PEEK, pr: null, ticket: { key: "ABC-1", url: "javascript:alert(1)" } };
    const rows = (await blameSection(buildSnapshot({ generation: 4, editor }), deps(stub(peek))))
      .rows;
    expect(rows.find((r) => r.label === "ABC-1")?.action).toBeUndefined();
  });

  test("never renders the author email", async () => {
    const section = await blameSection(buildSnapshot({ generation: 2, editor }), deps(stub(PEEK)));
    expect(JSON.stringify(section)).not.toContain("ada@example.test");
  });

  test("asks the Gateway about the cursor line one-based, by repo-relative ref", async () => {
    const seen: Array<{ ref: string; line?: number }> = [];
    const client: ContextClientLike = {
      agentsWhyPeek: async (p) => {
        seen.push(p);
        return PEEK as Awaited<ReturnType<ContextClientLike["agentsWhyPeek"]>>;
      },
      searchRanked: async () => [],
    };
    await blameSection(buildSnapshot({ generation: 3, editor }), deps(client));
    // 42, not 41: the editor's cursor line is zero-based and the Gateway
    // parameter is one-based (whyParams/toOneBased). Asserting 41 here would
    // pin the panel to the line ABOVE the cursor.
    expect(seen).toEqual([{ ref: "src/a.ts", line: 42 }]);
  });

  test("says so when the repo is not indexed yet, rather than showing an empty box", async () => {
    const empty = { ...PEEK, author: null, commitSha: null, commitSubject: null, pr: null };
    const section = await blameSection(buildSnapshot({ generation: 4, editor }), deps(stub(empty)));
    expect(section.rows).toEqual([]);
    expect(section.empty).toBe(
      "No history for this line yet — has `nimbus init` indexed this repo?",
    );
  });

  test("sits out while disconnected instead of failing", async () => {
    const section = await blameSection(buildSnapshot({ generation: 5, editor }), deps(undefined));
    expect(section.empty).toBe("Needs the Nimbus Gateway.");
    // And transient: "no Gateway" is a fact about right now, not about this
    // line, so the controller must not cache it against this key.
    expect(section.transient).toBe(true);
  });

  test("says so when there is no file", async () => {
    const section = await blameSection(buildSnapshot({ generation: 6 }), deps(stub(PEEK)));
    expect(section.empty).toBe("No file open.");
  });

  test("reports a failed lookup as an error row rather than throwing", async () => {
    const client: ContextClientLike = {
      agentsWhyPeek: async () => {
        throw new Error("socket closed");
      },
      searchRanked: async () => [],
    };
    const section = await blameSection(buildSnapshot({ generation: 7, editor }), deps(client));
    expect(section.rows[0]?.label).toContain("socket closed");
  });

  test("marks a failed lookup transient, so the controller does not cache it", async () => {
    const client: ContextClientLike = {
      agentsWhyPeek: async () => {
        throw new Error("socket closed");
      },
      searchRanked: async () => [],
    };
    const section = await blameSection(buildSnapshot({ generation: 8, editor }), deps(client));
    expect(section.transient).toBe(true);
  });

  test("a line known only through its ticket shows just the ticket row", async () => {
    // No author, time or sha means no person row; no subject, no commit row;
    // no PR, no PR row. Each row is conditional on its own field, so a sparse
    // peek must not produce empty or placeholder rows for the missing ones.
    const ticketOnly = {
      ...PEEK,
      author: null,
      commitSha: null,
      committedAt: null,
      commitSubject: null,
      pr: null,
      ticket: { key: "NIM-88", url: null },
    };
    const section = await blameSection(
      buildSnapshot({ generation: 9, editor }),
      deps(stub(ticketOnly)),
    );
    expect(section.rows).toEqual([{ label: "NIM-88", iconId: "tag" }]);
    expect(section.empty).toBeUndefined();
  });
});
