import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  type AttachEntryDeps,
  type ControllerLike,
  createAttachEntry,
  type IndexHit,
} from "../../src/chat/attach-entry.js";
import type { Attachment } from "../../src/chat/attachments.js";
import type { ExtensionToWebview } from "../../src/chat/chat-protocol.js";

type Posted = Extract<ExtensionToWebview, { type: "mentionResults" | "suggestion" }>;

function fakeController(): ControllerLike & { list: Attachment[] } {
  const list: Attachment[] = [];
  return {
    list,
    attach(a: Attachment): boolean {
      if (a.kind === "file" && list.some((x) => x.kind === "file" && x.path === a.path))
        return false;
      list.push(a);
      return true;
    },
    attachments: () => list,
  };
}

interface Harness {
  deps: AttachEntryDeps;
  ctl: ReturnType<typeof fakeController>;
  posted: Posted[];
  realpaths: Map<string, string>;
  dirs: Set<string>;
  files: string[];
  clock: { t: number };
  cacheFile: ReturnType<typeof vi.fn>;
  controller: ReturnType<typeof vi.fn>;
  reveal: ReturnType<typeof vi.fn>;
  warn: ReturnType<typeof vi.fn>;
  info: ReturnType<typeof vi.fn>;
  realpath: ReturnType<typeof vi.fn>;
  listFiles: ReturnType<typeof vi.fn>;
  searchRanked: ReturnType<typeof vi.fn>;
  attachIndexItem: ReturnType<typeof vi.fn>;
  logWarn: ReturnType<typeof vi.fn>;
}

function harness(rootOrNone: string | null = "/w"): Harness {
  const root = rootOrNone ?? undefined;
  const ctl = fakeController();
  const posted: Posted[] = [];
  const realpaths = new Map<string, string>();
  const dirs = new Set<string>();
  const files: string[] = [];
  const clock = { t: 0 };
  const cacheFile = vi.fn(async (_rel: string) => {});
  const controller = vi.fn((): ControllerLike | undefined => ctl);
  const reveal = vi.fn();
  const warn = vi.fn();
  const info = vi.fn();
  // Identity by default; a mapping overrides; a mapping to "" means "cannot resolve".
  const realpath = vi.fn(async (p: string): Promise<string | undefined> => {
    const m = realpaths.get(p);
    if (m === "") return undefined;
    return m ?? p;
  });
  const listFiles = vi.fn(async () => [...files]);
  const searchRanked = vi.fn(
    async (_q: string, _n: number): Promise<readonly IndexHit[] | undefined> => [],
  );
  const attachIndexItem = vi.fn(async () => {});
  const logWarn = vi.fn();
  const deps: AttachEntryDeps = {
    root: () => root,
    realpath,
    isDirectory: async (p) => dirs.has(p),
    listFiles,
    cacheFile,
    controller,
    attachedPaths: () => ctl.list.flatMap((a) => (a.kind === "file" ? [a.path] : [])),
    reveal,
    attachIndexItem,
    searchRanked,
    post: (m) => posted.push(m),
    warn,
    info,
    log: { error: vi.fn(), warn: logWarn, info: vi.fn(), debug: vi.fn() },
    now: () => clock.t,
  };
  return {
    deps,
    ctl,
    posted,
    realpaths,
    dirs,
    files,
    clock,
    cacheFile,
    controller,
    reveal,
    warn,
    info,
    realpath,
    listFiles,
    searchRanked,
    attachIndexItem,
    logWarn,
  };
}

function lastMention(posted: Posted[]): Extract<Posted, { type: "mentionResults" }> {
  const m = posted
    .filter((p): p is Extract<Posted, { type: "mentionResults" }> => p.type === "mentionResults")
    .at(-1);
  if (m === undefined) throw new Error("no mentionResults posted");
  return m;
}

function lastSuggestion(posted: Posted[]): Extract<Posted, { type: "suggestion" }> {
  const m = posted
    .filter((p): p is Extract<Posted, { type: "suggestion" }> => p.type === "suggestion")
    .at(-1);
  if (m === undefined) throw new Error("no suggestion posted");
  return m;
}

describe("attachFilePath", () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  test("attaches a regular file inside the root and caches it", async () => {
    const e = createAttachEntry(h.deps);
    expect(await e.attachFilePath("/w/src/a.ts")).toBe("attached");
    expect(h.cacheFile).toHaveBeenCalledWith("src/a.ts");
    expect(h.ctl.list).toEqual([{ kind: "file", path: "src/a.ts" }]);
    expect(h.reveal).toHaveBeenCalled();
  });

  test("attachFilePath refuses a symlink whose target is outside the root", async () => {
    h.realpaths.set("/w/link.ts", "/etc/passwd");
    const e = createAttachEntry(h.deps);
    expect(await e.attachFilePath("/w/link.ts")).toBe("outside");
    expect(h.cacheFile).not.toHaveBeenCalled();
    expect(h.ctl.list).toEqual([]);
  });

  test("an unresolvable path is unresolved", async () => {
    h.realpaths.set("/w/gone.ts", "");
    const e = createAttachEntry(h.deps);
    expect(await e.attachFilePath("/w/gone.ts")).toBe("unresolved");
    expect(h.ctl.list).toEqual([]);
  });

  test("attachFilePath refuses a link with an innocent name to a secret and warns", async () => {
    h.realpaths.set("/w/config.txt", "/w/.env");
    const e = createAttachEntry(h.deps);
    expect(await e.attachFilePath("/w/config.txt")).toBe("secret-target");
    expect(h.warn).toHaveBeenCalledWith(
      'Nimbus: "config.txt" is a link involving a file that may hold a secret and was not attached.',
    );
    expect(h.cacheFile).not.toHaveBeenCalled();
    expect(h.ctl.list).toEqual([]);
  });

  test("attachFilePath refuses a secret-named link to an innocent target", async () => {
    h.realpaths.set("/w/.env", "/w/config/app.txt");
    const e = createAttachEntry(h.deps);
    expect(await e.attachFilePath("/w/.env")).toBe("secret-target");
    expect(h.warn).toHaveBeenCalledWith(
      'Nimbus: ".env" is a link involving a file that may hold a secret and was not attached.',
    );
    expect(h.cacheFile).not.toHaveBeenCalled();
    expect(h.ctl.list).toEqual([]);
  });

  test("attachFilePath attaches a secret-named regular file without reading it", async () => {
    const e = createAttachEntry(h.deps);
    expect(await e.attachFilePath("/w/.env")).toBe("attached");
    expect(h.cacheFile).not.toHaveBeenCalled();
    expect(h.warn).not.toHaveBeenCalled();
    expect(h.ctl.list).toEqual([{ kind: "file", path: ".env" }]);
  });

  test("attachFilePath is a no-op for an already-attached path but still reveals", async () => {
    h.ctl.list.push({ kind: "file", path: "src/a.ts" });
    const e = createAttachEntry(h.deps);
    expect(await e.attachFilePath("/w/src/a.ts")).toBe("duplicate");
    expect(h.cacheFile).not.toHaveBeenCalled();
    expect(h.ctl.list).toHaveLength(1);
    expect(h.reveal).toHaveBeenCalledTimes(1);
  });

  test("attachFilePath resolves a drive-letter case mismatch", async () => {
    const w = harness("c:\\ws");
    w.realpath.mockImplementation(async (p: string) =>
      p.replace(/^[a-z]:/, (d) => d.toUpperCase()),
    );
    const e = createAttachEntry(w.deps);
    expect(await e.attachFilePath("c:\\ws\\src\\a.ts")).toBe("attached");
    expect(w.ctl.list).toEqual([{ kind: "file", path: "src/a.ts" }]);
    expect(w.cacheFile).toHaveBeenCalledWith("src/a.ts");
  });

  test("attachFilePath with no folder attaches nothing", async () => {
    const n = harness(null);
    const e = createAttachEntry(n.deps);
    expect(await e.attachFilePath("/w/a.ts")).toBe("no-folder");
    expect(n.controller).not.toHaveBeenCalled();
    expect(n.realpath).not.toHaveBeenCalled();
    expect(n.ctl.list).toEqual([]);
  });

  test("attachFilePath with no controller never reads", async () => {
    h.controller.mockReturnValue(undefined);
    const e = createAttachEntry(h.deps);
    expect(await e.attachFilePath("/w/a.ts")).toBe("no-controller");
    expect(h.realpath).not.toHaveBeenCalled();
    expect(h.cacheFile).not.toHaveBeenCalled();
  });

  test("attachFilePath on the root itself or a directory returns folder without reading", async () => {
    h.dirs.add("/w/src");
    const e = createAttachEntry(h.deps);
    expect(await e.attachFilePath("/w")).toBe("folder");
    expect(await e.attachFilePath("/w/src")).toBe("folder");
    expect(h.cacheFile).not.toHaveBeenCalled();
    expect(h.ctl.list).toEqual([]);
  });

  test("uses the controller it was given instead of asking for one", async () => {
    const other = fakeController();
    const e = createAttachEntry(h.deps);
    expect(await e.attachFilePath("/w/a.ts", other)).toBe("attached");
    expect(h.controller).not.toHaveBeenCalled();
    expect(other.list).toEqual([{ kind: "file", path: "a.ts" }]);
  });
});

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

describe("suggestion", () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  test("tracks the active file and offers its repo-relative path", () => {
    const e = createAttachEntry(h.deps);
    e.setActiveEditor("/w/src/a.ts");
    expect(lastSuggestion(h.posted)).toEqual({
      type: "suggestion",
      gen: 1,
      chip: { label: "src/a.ts" },
    });
  });

  test("suggestion clears for a file outside the root", () => {
    const e = createAttachEntry(h.deps);
    e.setActiveEditor("/w/src/a.ts");
    e.setActiveEditor("/elsewhere/b.ts");
    expect(lastSuggestion(h.posted)).toEqual({ type: "suggestion", gen: 2 });
  });

  test("suggestion clears when its document closes", () => {
    const e = createAttachEntry(h.deps);
    e.setActiveEditor("/w/src/a.ts");
    e.documentClosed("/w/src/other.ts");
    expect(h.posted).toHaveLength(1);
    e.documentClosed("/w/src/a.ts");
    expect(lastSuggestion(h.posted)).toEqual({ type: "suggestion", gen: 2 });
  });

  test("suggestion omitted when already attached", () => {
    h.ctl.list.push({ kind: "file", path: "src/a.ts" });
    const e = createAttachEntry(h.deps);
    e.setActiveEditor("/w/src/a.ts");
    expect(lastSuggestion(h.posted)).toEqual({ type: "suggestion", gen: 1 });
  });

  test("acceptSuggestion with the current gen attaches the tracked file", async () => {
    const e = createAttachEntry(h.deps);
    e.setActiveEditor("/w/src/a.ts");
    await e.acceptSuggestion(1);
    expect(h.ctl.list).toEqual([{ kind: "file", path: "src/a.ts" }]);
  });

  test("acceptSuggestion with a stale gen attaches nothing and re-posts", async () => {
    const e = createAttachEntry(h.deps);
    e.setActiveEditor("/w/src/a.ts");
    e.setActiveEditor("/w/src/b.ts");
    await e.acceptSuggestion(1);
    expect(h.ctl.list).toEqual([]);
    expect(lastSuggestion(h.posted)).toEqual({
      type: "suggestion",
      gen: 3,
      chip: { label: "src/b.ts" },
    });
  });
});

describe("dropFiles", () => {
  test("dropFiles skips invalid, remote, non-file, outside and folder entries and reports once", async () => {
    const h = harness();
    h.dirs.add("/w/src");
    h.realpaths.set("/w/link.ts", "/etc/x.ts");
    h.realpaths.set("/w/innocent.txt", "/w/.env");
    h.ctl.list.push({ kind: "file", path: "dup.ts" });
    const e = createAttachEntry(h.deps);
    await e.dropFiles([
      "invalid",
      { scheme: "file", authority: "host", fsPath: "/w/a.ts" },
      { scheme: "vscode-remote", authority: "", fsPath: "/w/a.ts" },
      { scheme: "file", authority: "", fsPath: "/other/a.ts" },
      { scheme: "file", authority: "", fsPath: "/w/link.ts" },
      { scheme: "file", authority: "", fsPath: "/w/src" },
      { scheme: "file", authority: "", fsPath: "/w/innocent.txt" },
      { scheme: "file", authority: "", fsPath: "/w/dup.ts" },
      { scheme: "file", authority: "", fsPath: "/w/ok.ts" },
    ]);
    expect(h.ctl.list).toEqual([
      { kind: "file", path: "dup.ts" },
      { kind: "file", path: "ok.ts" },
    ]);
    expect(h.warn).toHaveBeenCalledTimes(1);
    expect(h.info).toHaveBeenCalledTimes(1);
    expect(h.info).toHaveBeenCalledWith(
      "Nimbus: 6 dropped items were not attached (2 not a file, 1 remote, 2 outside the workspace, 1 folder).",
    );
  });

  test("dropFiles asks for the controller once", async () => {
    const h = harness();
    const e = createAttachEntry(h.deps);
    await e.dropFiles([
      { scheme: "file", authority: "", fsPath: "/w/a.ts" },
      { scheme: "file", authority: "", fsPath: "/w/b.ts" },
    ]);
    expect(h.controller).toHaveBeenCalledTimes(1);
    expect(h.ctl.list).toHaveLength(2);
    expect(h.info).not.toHaveBeenCalled();
  });

  test("a file attach still in flight when reset runs is not committed", async () => {
    const h = harness();
    let release: () => void = () => {};
    h.cacheFile.mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    const e = createAttachEntry(h.deps);
    const pending = e.attachFilePath("/w/a.ts");
    await vi.waitFor(() => expect(h.cacheFile).toHaveBeenCalled());
    e.reset(); // New Conversation
    release();
    expect(await pending).toBe("superseded");
    expect(h.ctl.list).toEqual([]);
  });

  test("a drop batch stops at a reset between its items", async () => {
    const h = harness();
    const e = createAttachEntry(h.deps);
    h.cacheFile.mockImplementationOnce(async () => {
      e.reset();
    });
    await e.dropFiles([
      { scheme: "file", authority: "", fsPath: "/w/a.ts" },
      { scheme: "file", authority: "", fsPath: "/w/b.ts" },
    ]);
    expect(h.ctl.list).toEqual([]);
    expect(h.cacheFile).toHaveBeenCalledTimes(1);
  });

  test("stops when no controller is available", async () => {
    const h = harness();
    h.controller.mockReturnValue(undefined);
    const e = createAttachEntry(h.deps);
    await e.dropFiles([{ scheme: "file", authority: "", fsPath: "/w/a.ts" }]);
    expect(h.realpath).not.toHaveBeenCalled();
    expect(h.info).not.toHaveBeenCalled();
  });
});
