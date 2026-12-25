// The openers of source, read-only JSON and diff documents, and their edge cases.

import { describe, expect, test, vi } from "vitest";
import { commands, env, Uri, workspace as vscodeWorkspace } from "vscode";
import {
  activateWithDeps,
  createDiffOpener,
  createReadonlyJsonOpener,
  createSourceOpener,
} from "../../../src/extension.js";
import type { IndexItem } from "../../../src/sidebar/index.js";
import type { ExtensionContextLike } from "../../../src/vscode-shim.js";
import { FakeMemento } from "../helpers/fake-memento.js";
import { window as stubWindow, workspace as stubWorkspace } from "../vscode-stub.js";
import { cmd, makeFixture, waitForConnect } from "./activation-fixture.js";
import { makeFakeClient } from "./fake-gateway-client.js";

describe("createSourceOpener", () => {
  const item = (url: string): IndexItem => ({ name: "x", url }) as unknown as IndexItem;

  test("opens a bare file path through the vscode.open command", async () => {
    const exec = vi.spyOn(commands, "executeCommand").mockResolvedValue(undefined);
    await createSourceOpener()(item("/abs/notes.txt"));
    expect(exec).toHaveBeenCalledWith("vscode.open", expect.objectContaining({ scheme: "file" }));
    exec.mockRestore();
  });

  test("treats a Windows drive path as a file, not a URI scheme", async () => {
    const exec = vi.spyOn(commands, "executeCommand").mockResolvedValue(undefined);
    await createSourceOpener()(item("C:\\proj\\file.ts"));
    expect(exec).toHaveBeenCalledWith("vscode.open", expect.objectContaining({ scheme: "file" }));
    exec.mockRestore();
  });

  test("opens an https url externally", async () => {
    const openExternal = vi.spyOn(env, "openExternal").mockResolvedValue(true);
    await createSourceOpener()(item("https://example.com/issue/1"));
    expect(openExternal).toHaveBeenCalledWith(expect.objectContaining({ scheme: "https" }));
    openExternal.mockRestore();
  });

  test("throws when the OS declines to open an external url", async () => {
    const openExternal = vi.spyOn(env, "openExternal").mockResolvedValue(false);
    await expect(createSourceOpener()(item("mailto:a@b.com"))).rejects.toThrow(/declined/);
    openExternal.mockRestore();
  });

  test("is a no-op for an item with an empty url", async () => {
    const exec = vi.spyOn(commands, "executeCommand").mockResolvedValue(undefined);
    const openExternal = vi.spyOn(env, "openExternal").mockResolvedValue(true);
    await createSourceOpener()(item(""));
    expect(exec).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
    exec.mockRestore();
    openExternal.mockRestore();
  });
});

describe("createReadonlyJsonOpener", () => {
  test("evicts oldest documents beyond the requested bound", async () => {
    const spy = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    const ctx: ExtensionContextLike = {
      subscriptions: [],
      workspaceState: new FakeMemento(),
      globalState: new FakeMemento(),
    };
    // The egress preview passes a small bound: a full outbound prompt is among
    // the largest strings this extension builds, and the shared opener keeps 50.
    const open = createReadonlyJsonOpener(ctx, 2);
    await open("a.md", "AAA");
    await open("b.md", "BBB");
    await open("c.md", "CCC");
    const provider = spy.mock.calls[0]?.[1] as {
      provideTextDocumentContent(uri: { path: string }): string;
    };
    expect(provider.provideTextDocumentContent({ path: "/1/a.md" })).toBe("");
    expect(provider.provideTextDocumentContent({ path: "/2/b.md" })).toBe("BBB");
    expect(provider.provideTextDocumentContent({ path: "/3/c.md" })).toBe("CCC");
    spy.mockRestore();
  });

  // Found in a real Extension Development Host, not here: the brief titles end
  // in "?" ("Nimbus — Why is this here?.md"), and a real `vscode.Uri.parse`
  // treats everything from "?" onward as the QUERY — so the provider is handed
  // a truncated path, the lookup misses, and the tab opens silently EMPTY.
  // This stub's Uri.parse does not split the query, which is exactly why unit
  // tests could not catch it. So the assertion feeds the provider the truncated
  // path a real Uri would produce.
  test("a title containing '?' still resolves, though Uri.parse truncates the path", async () => {
    const spy = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    const ctx: ExtensionContextLike = {
      subscriptions: [],
      workspaceState: new FakeMemento(),
      globalState: new FakeMemento(),
    };
    const open = createReadonlyJsonOpener(ctx);
    await open("Nimbus — Why is this here?.md", "WHY BODY");
    const provider = spy.mock.calls[0]?.[1] as {
      provideTextDocumentContent(uri: { path: string }): string;
    };
    // What a real Uri.parse hands back: "?.md" became the query.
    expect(provider.provideTextDocumentContent({ path: "/1/Nimbus — Why is this here" })).toBe(
      "WHY BODY",
    );
    // "#" is the fragment delimiter and truncates the same way.
    await open("Nimbus — issue #42.md", "HASH BODY");
    expect(provider.provideTextDocumentContent({ path: "/2/Nimbus — issue " })).toBe("HASH BODY");
    spy.mockRestore();
  });

  test("a title ending in '?' keeps its whole name and its .md in the opened Uri", async () => {
    const spy = vi.spyOn(commands, "executeCommand").mockResolvedValue(undefined);
    const ctx: ExtensionContextLike = {
      subscriptions: [],
      workspaceState: new FakeMemento(),
      globalState: new FakeMemento(),
    };
    await createReadonlyJsonOpener(ctx)("Nimbus — Who owns this?.md", "BODY");
    const uri = spy.mock.calls.at(-1)?.[1] as unknown as { path: string; query: string };
    expect(uri.path.endsWith("/Nimbus — Who owns this?.md")).toBe(true);
    expect(uri.query).toBe("");
    spy.mockRestore();
  });

  test("a report opens rendered; a source document and JSON open as text, unchanged", async () => {
    const register = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    const exec = vi.spyOn(commands, "executeCommand").mockResolvedValue(undefined);
    const show = vi.spyOn(stubWindow, "showTextDocument");
    const shown = show.mock.calls.length;
    const ctx: ExtensionContextLike = {
      subscriptions: [],
      workspaceState: new FakeMemento(),
      globalState: new FakeMemento(),
    };
    const open = createReadonlyJsonOpener(ctx);
    const text = "![x](https://evil.example/a.png) <img src=x> `<name>` 1 < 2";
    await open("Nimbus — Who owns this?.md", text);
    expect(exec).toHaveBeenCalledWith(
      "markdown.showPreview",
      expect.objectContaining({ path: "/1/Nimbus — Who owns this?.md" }),
      undefined,
      { locked: true },
    );
    expect(show.mock.calls).toHaveLength(shown);

    exec.mockClear();
    await open("Nimbus outbound.md", text, "source");
    await open("entry.json", text);
    expect(exec).not.toHaveBeenCalled();
    expect(show.mock.calls).toHaveLength(shown + 2);

    const provider = register.mock.calls.at(-1)?.[1] as {
      provideTextDocumentContent(uri: { path: string }): string;
    };
    const body = (n: number) => provider.provideTextDocumentContent({ path: `/${n}/x` });
    expect(body(1)).not.toMatch(/!\[|<[a-z]/);
    expect(body(1).replaceAll("\u2060", "")).toBe(text);
    expect(body(2)).toBe(text);
    expect(body(3)).toBe(text);

    // With the built-in Markdown extension off, the report still opens, as it was written.
    exec.mockRejectedValue(new Error("command 'markdown.showPreview' not found"));
    await open("Nimbus review.md", text);
    expect(show.mock.calls).toHaveLength(shown + 3);
    expect(body(5)).toBe(text);
    for (const s of [register, exec, show]) s.mockRestore();
  });

  // activate() builds TWO of these — the shared one (50) and the pre-flight
  // preview's own (5) — each with its own document map and its own sequence
  // counter. A scheme, though, resolves through ONE provider: register a second
  // for the same scheme and it shadows the first, so documents opened by the
  // other opener resolve to "" and the tab opens SILENTLY EMPTY.
  //
  // Found in a real window, behind the withProgress defect: once any "Show full
  // text" had registered the preview's opener, every later shared-opener tab —
  // the workflow run report among them — came up blank. Both maps also key on a
  // bare sequence number, so a collision could serve one surface's text under
  // another's tab: in an extension whose whole point is showing what leaves,
  // that is worse than blank.
  test("two openers get their own scheme, so neither shadows the other", async () => {
    const spy = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    const opened = vi.spyOn(vscodeWorkspace, "openTextDocument");
    const ctx: ExtensionContextLike = {
      subscriptions: [],
      workspaceState: new FakeMemento(),
      globalState: new FakeMemento(),
    };
    const preview = createReadonlyJsonOpener(ctx, 5);
    const shared = createReadonlyJsonOpener(ctx);
    await preview("Nimbus outbound.md", "PREVIEW BODY", "source");
    await shared("workflow-run-run-1.md", "REPORT BODY", "source");

    const [previewScheme, previewProvider] = spy.mock.calls[0] as unknown as [
      string,
      { provideTextDocumentContent(uri: { path: string }): string },
    ];
    const [sharedScheme, sharedProvider] = spy.mock.calls[1] as unknown as [
      string,
      { provideTextDocumentContent(uri: { path: string }): string },
    ];
    expect(sharedScheme).not.toBe(previewScheme);
    // Each provider still serves its own document — the sequence numbers are
    // per-opener, so both documents are "/1/…" and only the scheme tells them
    // apart.
    expect(previewProvider.provideTextDocumentContent({ path: "/1/Nimbus outbound.md" })).toBe(
      "PREVIEW BODY",
    );
    expect(sharedProvider.provideTextDocumentContent({ path: "/1/workflow-run-run-1.md" })).toBe(
      "REPORT BODY",
    );
    // And the document each opener OPENS carries its own scheme: renaming the
    // registration alone would fix nothing.
    const uris = opened.mock.calls.map((c) => String(c[0]));
    expect(uris[0]?.startsWith(`${previewScheme}:`)).toBe(true);
    expect(uris[1]?.startsWith(`${sharedScheme}:`)).toBe(true);
    spy.mockRestore();
    opened.mockRestore();
  });
});

// Same defect class as the read-only opener above, fixed before it could bite:
// this one's path segment is a redacted basename, and "?" is illegal in a
// Windows filename, so it was latent rather than live. Issue #83.
describe("createDiffOpener", () => {
  test("resolves both sides even when the file name truncates the path", async () => {
    const spy = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    const ctx: ExtensionContextLike = {
      subscriptions: [],
      workspaceState: new FakeMemento(),
      globalState: new FakeMemento(),
    };
    const openDiff = createDiffOpener(ctx);
    await openDiff({ title: "T", left: "LEFT", right: "RIGHT", fileName: "we?ird.ts" });
    const provider = spy.mock.calls[0]?.[1] as {
      provideTextDocumentContent(uri: { path: string }): string;
    };
    // Derived through the stub's Uri.parse rather than hand-written, so this
    // asserts against the same truncation a real Uri performs.
    const left = Uri.parse("nimbus-diff:/1/original/we?ird.ts");
    const right = Uri.parse("nimbus-diff:/1/nimbus/we?ird.ts");
    expect(left.path).toBe("/1/original/we"); // proves the stub truncates
    expect(provider.provideTextDocumentContent(left)).toBe("LEFT");
    expect(provider.provideTextDocumentContent(right)).toBe("RIGHT");
    spy.mockRestore();
  });

  test("keeps the two sides distinct within one sequence", async () => {
    const spy = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    const ctx: ExtensionContextLike = {
      subscriptions: [],
      workspaceState: new FakeMemento(),
      globalState: new FakeMemento(),
    };
    const openDiff = createDiffOpener(ctx);
    await openDiff({ title: "T", left: "L1", right: "R1", fileName: "a.ts" });
    await openDiff({ title: "T", left: "L2", right: "R2", fileName: "a.ts" });
    const provider = spy.mock.calls[0]?.[1] as {
      provideTextDocumentContent(uri: { path: string }): string;
    };
    expect(provider.provideTextDocumentContent({ path: "/1/original/a.ts" })).toBe("L1");
    expect(provider.provideTextDocumentContent({ path: "/1/nimbus/a.ts" })).toBe("R1");
    expect(provider.provideTextDocumentContent({ path: "/2/original/a.ts" })).toBe("L2");
    expect(provider.provideTextDocumentContent({ path: "/2/nimbus/a.ts" })).toBe("R2");
    spy.mockRestore();
  });
});

describe("openers: edges of the virtual documents", () => {
  test("the read-only opener resolves an unknown or malformed URI to an empty document", async () => {
    const spy = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    try {
      const ctx: ExtensionContextLike = {
        subscriptions: [],
        workspaceState: new FakeMemento(),
        globalState: new FakeMemento(),
      };
      await createReadonlyJsonOpener(ctx)("a.md", "AAA");
      const provider = spy.mock.calls[0]?.[1] as {
        provideTextDocumentContent(uri: { path: string }): string;
      };
      expect(provider.provideTextDocumentContent({ path: "/1/a.md" })).toBe("AAA");
      expect(provider.provideTextDocumentContent({ path: "/99/a.md" })).toBe("");
      expect(provider.provideTextDocumentContent({ path: "" })).toBe("");
    } finally {
      spy.mockRestore();
    }
  });

  test("the diff opener keeps the newest ten diffs and forgets older ones", async () => {
    const spy = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    try {
      const ctx: ExtensionContextLike = {
        subscriptions: [],
        workspaceState: new FakeMemento(),
        globalState: new FakeMemento(),
      };
      const openDiff = createDiffOpener(ctx);
      for (let i = 1; i <= 11; i += 1) {
        await openDiff({ title: "T", left: `L${i}`, right: `R${i}`, fileName: "a.ts" });
      }
      const provider = spy.mock.calls[0]?.[1] as {
        provideTextDocumentContent(uri: { path: string }): string;
      };
      // 20 documents fit — two per diff — so the first diff is the one evicted.
      expect(provider.provideTextDocumentContent({ path: "/1/original/a.ts" })).toBe("");
      expect(provider.provideTextDocumentContent({ path: "/1/nimbus/a.ts" })).toBe("");
      expect(provider.provideTextDocumentContent({ path: "/2/original/a.ts" })).toBe("L2");
      expect(provider.provideTextDocumentContent({ path: "/11/nimbus/a.ts" })).toBe("R11");
    } finally {
      spy.mockRestore();
    }
  });

  test("the proof saver suggests the workspace folder, and saves nothing when cancelled", async () => {
    const dialog = vi.spyOn(stubWindow, "showSaveDialog").mockResolvedValue(undefined as never);
    const writeFile = vi.spyOn(stubWorkspace.fs, "writeFile");
    stubWorkspace.workspaceFolders = [{ uri: Uri.file("/home/dev/proj") as never }];
    try {
      const f = makeFixture({
        realProofSave: true,
        quickPickAnswers: [{ label: "Last 7 days" }],
        openClient: makeFakeClient({
          egressProveWindow: async () => ({ rows: [], verify: { ok: true } }),
        } as never),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.proveEgressWindow")();
      const options = dialog.mock.calls[0]?.[0] as {
        filters: Record<string, string[]>;
        defaultUri?: { toString(): string };
      };
      expect(options.filters).toEqual({ HTML: ["html"], JSON: ["json"] });
      expect(options.defaultUri?.toString()).toMatch(/^\/home\/dev\/proj\/egress-proof-\d+\.html$/);
      expect(writeFile).not.toHaveBeenCalled();
      expect(f.infoMessages.some((m) => /proof saved/i.test(m))).toBe(false);
    } finally {
      dialog.mockRestore();
      writeFile.mockRestore();
      stubWorkspace.workspaceFolders = undefined;
    }
  });
});
