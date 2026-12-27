import { afterEach, describe, expect, test, vi } from "vitest";
import * as vscode from "vscode";

import { createStreamDocs } from "../../src/real-stream-doc.js";

type Provider = {
  onDidChange: (l: (uri: { path: string }) => void) => unknown;
  provideTextDocumentContent(uri: { path: string }): string;
};

function capture(): { provider: () => Provider; shown: unknown[] } {
  let provider: Provider | undefined;
  vi.spyOn(vscode.workspace, "registerTextDocumentContentProvider").mockImplementation(((
    _scheme: string,
    p: unknown,
  ) => {
    provider = p as Provider;
    return { dispose: () => undefined };
  }) as never);
  const shown: unknown[] = [];
  vi.spyOn(vscode.window, "showTextDocument").mockImplementation((async (
    _doc: unknown,
    opts: unknown,
  ) => {
    shown.push(opts);
  }) as never);
  return {
    provider: () => {
      if (provider === undefined) throw new Error("no provider registered");
      return provider;
    },
    shown,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("createStreamDocs", () => {
  test("opens beside, keeping focus, and serves the text by sequence even for a title with ?", async () => {
    const c = capture();
    const docs = createStreamDocs();
    const w = docs.writerFor("Why is this here?.md");
    await w.open("hello");
    expect(c.shown).toEqual([
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true, preview: false },
    ]);
    const uri = vscode.Uri.parse(`x:/1/Why is this here?.md`);
    expect(c.provider().provideTextDocumentContent(uri)).toBe("hello");
    docs.dispose();
  });

  test("appends refresh at most once per 100 ms, and flush shows the rest at once", async () => {
    vi.useFakeTimers();
    const c = capture();
    const docs = createStreamDocs();
    const w = docs.writerFor("r.md");
    await w.open("a");
    const fired: string[] = [];
    c.provider().onDidChange(() => fired.push(c.provider().provideTextDocumentContent(uriOf(1))));
    w.append("b");
    w.append("c");
    expect(fired).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(fired).toEqual(["abc"]);
    w.append("d");
    await w.flush();
    expect(fired).toEqual(["abc", "abcd"]);
    vi.advanceTimersByTime(200);
    expect(fired).toHaveLength(2);
    docs.dispose();
  });

  test("replace on a writer that never opened opens it with that text, then re-shows", async () => {
    const c = capture();
    const docs = createStreamDocs();
    const w = docs.writerFor("r.md");
    expect(w.isOpen()).toBe(false);
    await w.replace("whole");
    await w.replace("again");
    // One opening; the second replace re-shows the tab rather than reopening.
    expect(c.shown).toHaveLength(2);
    expect(c.provider().provideTextDocumentContent(uriOf(1))).toBe("again");
    docs.dispose();
  });

  test("replace re-shows the tab so a closed one reappears", async () => {
    const c = capture();
    const docs = createStreamDocs();
    const w = docs.writerFor("r.md");
    await w.open("a");
    expect(c.shown).toHaveLength(1);
    await w.replace("final");
    expect(c.shown).toHaveLength(2);
    expect(c.shown[1]).toEqual({
      viewColumn: vscode.ViewColumn.Beside,
      preserveFocus: true,
      preview: false,
    });
    docs.dispose();
  });

  test("replace shows the final text at once and drops the refresh that was waiting", async () => {
    vi.useFakeTimers();
    const c = capture();
    const docs = createStreamDocs();
    const w = docs.writerFor("r.md");
    await w.open("a");
    const fired: string[] = [];
    c.provider().onDidChange(() => fired.push(c.provider().provideTextDocumentContent(uriOf(1))));
    w.append("b");
    await w.replace("final");
    expect(fired).toEqual(["final"]);
    vi.advanceTimersByTime(500);
    expect(fired).toEqual(["final"]);
    docs.dispose();
  });

  test("flush with nothing new does not refresh the tab", async () => {
    const c = capture();
    const docs = createStreamDocs();
    const w = docs.writerFor("r.md");
    await w.open("a");
    const fired = vi.fn();
    c.provider().onDidChange(fired);
    await w.flush();
    expect(fired).not.toHaveBeenCalled();
    docs.dispose();
  });

  test("a second open shares the first: one tab, the first text", async () => {
    const c = capture();
    const docs = createStreamDocs();
    const w = docs.writerFor("r.md");
    await Promise.all([w.open("first"), w.open("second")]);
    expect(c.shown).toHaveLength(1);
    expect(c.provider().provideTextDocumentContent(uriOf(1))).toBe("first");
    docs.dispose();
  });

  test("keeps the newest 50 replies and forgets the oldest", async () => {
    const c = capture();
    const docs = createStreamDocs();
    for (let i = 1; i <= 51; i += 1) await docs.writerFor("r.md").open(`reply ${i}`);
    expect(c.provider().provideTextDocumentContent(uriOf(1))).toBe("");
    expect(c.provider().provideTextDocumentContent(uriOf(2))).toBe("reply 2");
    expect(c.provider().provideTextDocumentContent(uriOf(51))).toBe("reply 51");
    docs.dispose();
  });

  test("dispose clears a pending refresh", async () => {
    vi.useFakeTimers();
    const c = capture();
    const docs = createStreamDocs();
    const w = docs.writerFor("r.md");
    await w.open("a");
    const fired = vi.fn();
    c.provider().onDidChange(fired);
    w.append("b");
    expect(vi.getTimerCount()).toBe(1);
    docs.dispose();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(500);
    expect(fired).not.toHaveBeenCalled();
  });
});

function uriOf(seq: number): { path: string } {
  return { path: `/${seq}/r.md` };
}
