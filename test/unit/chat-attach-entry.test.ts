import { beforeEach, describe, expect, test, vi } from "vitest";
import { createAttachEntry } from "../../src/chat/attach-entry.js";
import {
  fakeController,
  type Harness,
  harness,
  type Posted,
} from "./helpers/chat-attach-entry-harness.js";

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
