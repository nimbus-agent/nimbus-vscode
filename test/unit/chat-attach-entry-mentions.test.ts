// Attaching by @ mention.

import { beforeEach, describe, expect, test } from "vitest";
import { createAttachEntry, type IndexHit } from "../../src/chat/attach-entry.js";
import { type Harness, harness, type Posted } from "./helpers/chat-attach-entry-harness.js";

function lastMention(posted: Posted[]): Extract<Posted, { type: "mentionResults" }> {
  const m = posted
    .filter((p): p is Extract<Posted, { type: "mentionResults" }> => p.type === "mentionResults")
    .at(-1);
  if (m === undefined) throw new Error("no mentionResults posted");
  return m;
}

describe("mentionQuery", () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.files.push("/w/src/chat.ts", "/w/README.md");
  });

  test("lists ranked repo-relative files with m<seq>:<n> keys", async () => {
    const e = createAttachEntry(h.deps);
    await e.mentionQuery(3, "cha");
    const m = lastMention(h.posted);
    expect(m.seq).toBe(3);
    expect(m.items).toEqual([{ key: "m3:0", kind: "file", label: "src/chat.ts", description: "" }]);
    expect(m.indexState).toBe("ok");
  });

  test("mentionQuery skips the index under 2 chars", async () => {
    const e = createAttachEntry(h.deps);
    await e.mentionQuery(1, "c");
    expect(h.searchRanked).not.toHaveBeenCalled();
    expect(lastMention(h.posted).indexState).toBe("skipped");
  });

  test("mentionQuery reports unavailable when disconnected and when searchRanked throws", async () => {
    const e = createAttachEntry(h.deps);
    h.searchRanked.mockResolvedValueOnce(undefined);
    await e.mentionQuery(1, "chat");
    expect(lastMention(h.posted).indexState).toBe("unavailable");
    h.searchRanked.mockRejectedValueOnce(new Error("boom"));
    await e.mentionQuery(2, "chat");
    expect(lastMention(h.posted).indexState).toBe("unavailable");
    expect(h.logWarn).toHaveBeenCalled();
    expect(lastMention(h.posted).items.map((i) => i.label)).toEqual(["src/chat.ts"]);
  });

  test("mentionQuery keeps only folder-0 files", async () => {
    h.files.push("/other/chat-other.ts", "/workspace/chat2.ts");
    const e = createAttachEntry(h.deps);
    await e.mentionQuery(1, "");
    expect(lastMention(h.posted).items.map((i) => i.label)).toEqual(["src/chat.ts", "README.md"]);
  });

  test("with no folder there are no file rows", async () => {
    const n = harness(null);
    n.files.push("/w/a.ts");
    const e = createAttachEntry(n.deps);
    await e.mentionQuery(1, "");
    expect(lastMention(n.posted).items).toEqual([]);
  });

  test("the active file ranks first for an empty query", async () => {
    const e = createAttachEntry(h.deps);
    e.setActiveEditor("/w/README.md");
    await e.mentionQuery(1, "");
    expect(lastMention(h.posted).items.map((i) => i.label)).toEqual(["README.md", "src/chat.ts"]);
  });

  test("caches the file list for 30 s", async () => {
    const e = createAttachEntry(h.deps);
    await e.mentionQuery(1, "");
    h.clock.t = 29_999;
    await e.mentionQuery(2, "");
    expect(h.listFiles).toHaveBeenCalledTimes(1);
    h.clock.t = 30_000;
    await e.mentionQuery(3, "");
    expect(h.listFiles).toHaveBeenCalledTimes(2);
  });

  test("ignores an over-long query and a seq lower than the highest seen", async () => {
    const e = createAttachEntry(h.deps);
    await e.mentionQuery(1, "x".repeat(201));
    expect(h.posted).toEqual([]);
    await e.mentionQuery(5, "");
    await e.mentionQuery(4, "");
    expect(h.posted.map((p) => (p.type === "mentionResults" ? p.seq : -1))).toEqual([5]);
  });

  test("a slower older mentionQuery neither posts nor replaces the newer set", async () => {
    let release: (v: readonly IndexHit[]) => void = () => {};
    h.searchRanked.mockImplementationOnce(
      () =>
        new Promise<readonly IndexHit[]>((r) => {
          release = r;
        }),
    );
    const e = createAttachEntry(h.deps);
    const slow = e.mentionQuery(1, "chat");
    await e.mentionQuery(2, "readme");
    release([{ indexPrimaryKey: "k", name: "late", service: "github" }]);
    await slow;
    expect(h.posted.map((p) => (p.type === "mentionResults" ? p.seq : -1))).toEqual([2]);
    // The newer set is still the stored one: its key resolves.
    await e.mentionPick("m2:0");
    expect(h.ctl.list).toEqual([{ kind: "file", path: "README.md" }]);
  });

  test("index mention carries service · itemType description and omits absent keys", async () => {
    h.searchRanked.mockResolvedValueOnce([
      {
        indexPrimaryKey: "a",
        name: "Issue 1",
        service: "github",
        itemType: "issue",
        url: "https://x/1",
        semanticSnippet: "body",
      },
      { indexPrimaryKey: "b", name: "Doc", service: "notion" },
    ]);
    const e = createAttachEntry(h.deps);
    await e.mentionQuery(7, "zz");
    const m = lastMention(h.posted);
    expect(h.searchRanked).toHaveBeenCalledWith("zz", 5);
    expect(m.items).toEqual([
      { key: "m7:0", kind: "index", label: "Issue 1", description: "github · issue" },
      { key: "m7:1", kind: "index", label: "Doc", description: "notion" },
    ]);
    await e.mentionPick("m7:0");
    expect(h.attachIndexItem).toHaveBeenLastCalledWith(
      { id: "a", name: "Issue 1", service: "github", itemType: "issue", url: "https://x/1" },
      "body",
    );
    await e.mentionPick("m7:1");
    const call = h.attachIndexItem.mock.calls.at(-1);
    expect(call).toEqual([{ id: "b", name: "Doc", service: "notion" }, ""]);
    expect(Object.keys((call?.[0] ?? {}) as object)).toEqual(["id", "name", "service"]);
  });

  test("an empty itemType or url is treated as absent in both the row and the pick", async () => {
    h.searchRanked.mockResolvedValueOnce([
      { indexPrimaryKey: "c", name: "Blank", service: "slack", itemType: "", url: "" },
    ]);
    const e = createAttachEntry(h.deps);
    await e.mentionQuery(3, "bl");
    expect(lastMention(h.posted).items).toEqual([
      { key: "m3:0", kind: "index", label: "Blank", description: "slack" },
    ]);
    await e.mentionPick("m3:0");
    const call = h.attachIndexItem.mock.calls.at(-1);
    expect(Object.keys((call?.[0] ?? {}) as object)).toEqual(["id", "name", "service"]);
  });

  test("keeps at most 5 index rows", async () => {
    h.searchRanked.mockResolvedValueOnce(
      Array.from({ length: 7 }, (_, i) => ({
        indexPrimaryKey: `k${i}`,
        name: `n${i}`,
        service: "s",
      })),
    );
    const e = createAttachEntry(h.deps);
    await e.mentionQuery(1, "nn");
    expect(lastMention(h.posted).items.filter((i) => i.kind === "index")).toHaveLength(5);
  });
});

describe("mentionPick", () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.files.push("/w/src/chat.ts", "/w/.env");
  });

  test("attaches the picked file", async () => {
    const e = createAttachEntry(h.deps);
    await e.mentionQuery(1, "chat");
    await e.mentionPick("m1:0");
    expect(h.ctl.list).toEqual([{ kind: "file", path: "src/chat.ts" }]);
    expect(h.cacheFile).toHaveBeenCalledWith("src/chat.ts");
  });

  test("mentionPick ignores a key from a superseded seq", async () => {
    const e = createAttachEntry(h.deps);
    await e.mentionQuery(1, "chat");
    await e.mentionQuery(2, "chat");
    await e.mentionPick("m1:0");
    expect(h.ctl.list).toEqual([]);
    expect(h.attachIndexItem).not.toHaveBeenCalled();
  });

  test("mentionPick rejects a malformed key", async () => {
    const e = createAttachEntry(h.deps);
    await e.mentionQuery(1, "chat");
    await e.mentionPick("m1:0 ");
    await e.mentionPick("x1:0");
    await e.mentionPick("m1:9");
    expect(h.ctl.list).toEqual([]);
  });

  test("mention of a secret file never calls cacheFile", async () => {
    const e = createAttachEntry(h.deps);
    await e.mentionQuery(1, ".env");
    await e.mentionPick("m1:0");
    expect(h.ctl.list).toEqual([{ kind: "file", path: ".env" }]);
    expect(h.cacheFile).not.toHaveBeenCalled();
  });

  test("a mentionQuery still in flight when reset runs posts and stores nothing", async () => {
    let release: (v: readonly IndexHit[]) => void = () => {};
    h.searchRanked.mockImplementationOnce(
      () =>
        new Promise<readonly IndexHit[]>((r) => {
          release = r;
        }),
    );
    const e = createAttachEntry(h.deps);
    const old = e.mentionQuery(1, "readme"); // the closed panel's query
    e.reset(); // the panel closes; a reopened one starts again at seq 1
    await e.mentionQuery(1, "chat");
    release([{ indexPrimaryKey: "k", name: "late", service: "github" }]);
    await old;
    expect(h.posted.map((p) => (p.type === "mentionResults" ? p.seq : -1))).toEqual([1]);
    await e.mentionPick("m1:0");
    expect(h.ctl.list).toEqual([{ kind: "file", path: "src/chat.ts" }]);
  });

  test("reset clears the stored set and the seq counter", async () => {
    const e = createAttachEntry(h.deps);
    await e.mentionQuery(9, "chat");
    e.reset();
    await e.mentionPick("m9:0");
    expect(h.ctl.list).toEqual([]);
    await e.mentionQuery(1, "chat");
    expect(lastMention(h.posted).seq).toBe(1);
  });
});
