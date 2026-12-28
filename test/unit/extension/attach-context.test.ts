// Attach Context to Ask: the picker over workspace files and index hits, and what it refuses.

import { describe, expect, test, vi } from "vitest";
import { activateWithDeps } from "../../../src/extension.js";
import { cmd, makeFixture, teardown, waitForConnect } from "./activation-fixture.js";
import { lastAttachments } from "./attachment-messages.js";
import { doneAskStream } from "./fake-ask-stream.js";
import { type ClientLike, connectsOnce, makeFakeClient } from "./fake-gateway-client.js";

describe("activateWithDeps", () => {
  test("nimbus.attachContext excludes node_modules and primes+attaches the chosen file", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/src/a.ts" }],
      fileContents: { "/home/dev/proj/src/a.ts": "console.log('hi');\n" },
      openClient: makeFakeClient({ searchRanked: async () => [] } as never),
      quickPickAnswers: [
        {
          label: "$(file) src/a.ts",
          pickKind: "file",
          path: "src/a.ts",
          fsPath: "/home/dev/proj/src/a.ts",
        },
      ],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();

    const findFiles = f.deps.workspace.findFiles as ReturnType<typeof vi.fn>;
    expect(findFiles).toHaveBeenCalledWith(
      "**/*",
      "**/{node_modules,dist,out,build,.git,coverage}/**",
      200,
    );

    const posted = lastAttachments(f);
    expect(posted?.chips).toHaveLength(1);
    expect(posted?.chips[0]?.label).toBe("src/a.ts");
    // Primed BEFORE attach: had cacheFile never been awaited, this would read
    // "unreadable · not sent" even though the file is perfectly readable.
    expect(posted?.chips[0]?.state).toBe("sent");
  });

  test("nimbus.attachContext lists both files and index hits, each with its own icon", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/src/a.ts" }],
      openClient: makeFakeClient({
        searchRanked: async () => [
          { name: "Q3 Deck", service: "gdrive", indexPrimaryKey: "gdrive:1", itemType: "file" },
        ],
      } as never),
      quickPickAnswers: [undefined],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();

    const showQuickPick = f.deps.window.showQuickPick as ReturnType<typeof vi.fn>;
    const items = showQuickPick.mock.calls[0]?.[0] as Array<{ label: string }>;
    expect(items.some((i) => i.label === "$(file) src/a.ts")).toBe(true);
    expect(items.some((i) => i.label === "$(database) Q3 Deck")).toBe(true);
  });

  // The picker is shown while the panel it opens is still loading: a panel
  // created WITH focus takes it as its webview loads, and a Quick Pick that
  // loses focus closes, so the picker vanished before the user (or the UI
  // suite, which caught it) could choose. The panel opens beside, unfocused.
  test("nimbus.attachContext opens the Ask panel without taking the picker's focus", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/src/a.ts" }],
      openClient: makeFakeClient({ searchRanked: async () => [] } as never),
      quickPickAnswers: [undefined],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();

    expect(f.panelOpenOpts).toEqual([{ preserveFocus: true }]);
  });

  // Degraded state the attach design requires: "searchRanked throws while
  // picking → the picker shows files only, with a row explaining the index
  // is unavailable." Before this fix, a thrown searchRanked only produced a
  // `log.warn` — a user with the Gateway down saw a files-only picker
  // indistinguishable from "your index is empty".
  test("nimbus.attachContext shows a status row (not silence) when searchRanked throws", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/src/a.ts" }],
      openClient: makeFakeClient({
        searchRanked: async () => {
          throw new Error("index down");
        },
      } as never),
      quickPickAnswers: [undefined],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();

    const showQuickPick = f.deps.window.showQuickPick as ReturnType<typeof vi.fn>;
    const items = showQuickPick.mock.calls[0]?.[0] as Array<{
      label: string;
      pickKind?: string;
    }>;
    expect(items.some((i) => i.label === "$(file) src/a.ts")).toBe(true);
    const status = items.find((i) => i.pickKind === "status");
    expect(status?.label).toContain("Index unavailable");
  });

  test("nimbus.attachContext after the Gateway dropped: files only, and a row that says why", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/src/a.ts" }],
      openClient: connectsOnce(makeFakeClient()),
      quickPickAnswers: [undefined],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.newConversation")(); // the panel exists...
    await cmd(f, "nimbus.reconnect")(); // ...and then the Gateway goes
    await cmd(f, "nimbus.attachContext")();

    const items = vi.mocked(f.deps.window.showQuickPick).mock.calls[0]?.[0];
    expect(items?.map((i) => [i.label, i.description])).toEqual([
      ["$(file) src/a.ts", undefined],
      [
        "$(warning) Index unavailable",
        "Nimbus is not connected to the Gateway — showing files only",
      ],
    ]);
    teardown(f);
  });

  test("nimbus.attachContext refuses a picked file that a link leads out of the workspace", async () => {
    const link = "/home/dev/proj/notes.md";
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: link }],
      realpaths: { [link]: "/home/dev/elsewhere/notes.md" },
      openClient: makeFakeClient({ searchRanked: async () => [] } as never),
      quickPickAnswers: [
        { label: "$(file) notes.md", pickKind: "file", path: "notes.md", fsPath: link },
      ],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();
    expect(f.warnMessages).toEqual([
      'Nimbus: "notes.md" resolves outside the workspace folder and was not attached.',
    ]);
    expect(lastAttachments(f)).toBeUndefined();
  });

  // Selecting the status row must be a no-op — it exists to explain absence,
  // not to be attached.
  test("nimbus.attachContext's status row cannot itself be attached", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      openClient: makeFakeClient({
        searchRanked: async () => {
          throw new Error("index down");
        },
      } as never),
      quickPickAnswers: [{ label: "$(warning) Index unavailable", pickKind: "status" }],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();
    expect(lastAttachments(f)).toBeUndefined();
  });

  test("nimbus.attachContext refuses a secret-shaped index hit with a warning instead of attaching it", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      openClient: makeFakeClient({ searchRanked: async () => [] } as never),
      quickPickAnswers: [
        {
          label: "$(database) .env",
          pickKind: "index",
          item: { id: "x", name: ".env", service: "gdrive" },
          snippet: "SECRET=1",
        },
      ],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();

    expect(f.warnMessages.some((m) => m.includes(".env") && m.includes("secret"))).toBe(true);
    expect(lastAttachments(f)).toBeUndefined();
  });

  // A row whose semanticSnippet already came back from the browse
  // (searchRanked({limit})) call must not trigger a SECOND, per-attach
  // lookup — attachIndexItem's fetch is a fallback for an absent snippet,
  // not an unconditional re-query.
  test("nimbus.attachContext's index rows skip the snippet lookup when one is already known", async () => {
    const askStream = doneAskStream();
    const searchRanked = vi.fn(async (_p: { name?: string; limit?: number }) => []);
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      openClient: makeFakeClient({ askStream, searchRanked } as unknown as Partial<ClientLike>),
      inputBoxAnswers: ["hi"],
      quickPickAnswers: [
        {
          label: "$(database) Report",
          pickKind: "index",
          item: { id: "x", name: "Report", service: "github" },
          snippet: "Already-known snippet content.",
        },
      ],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();

    // Exactly one call: the browse that built the picker's rows. A second
    // call (the named lookup) would mean the known snippet was ignored.
    expect(searchRanked).toHaveBeenCalledTimes(1);
    expect(searchRanked).toHaveBeenCalledWith({ limit: expect.any(Number) });

    await cmd(f, "nimbus.ask")();
    const sent = (askStream.mock.calls[0]?.[0] as string | undefined) ?? "";
    expect(sent).toContain("Already-known snippet content.");
  });

  test("openAttachPicker and detachContext webview messages route to the attach picker and detach", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/src/a.ts" }],
      fileContents: { "/home/dev/proj/src/a.ts": "console.log('hi');\n" },
      openClient: makeFakeClient({
        askStream: doneAskStream(),
        searchRanked: async () => [],
      } as unknown as Partial<ClientLike>),
      inputBoxAnswers: ["hi"],
      quickPickAnswers: [
        {
          label: "$(file) src/a.ts",
          pickKind: "file",
          path: "src/a.ts",
          fsPath: "/home/dev/proj/src/a.ts",
        },
      ],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // Ask first, so the panel exists and registers its onMessage handler.
    await cmd(f, "nimbus.ask")();
    const fire = f.webviewMessageHandlers[0];
    if (fire === undefined) throw new Error("no webview message handler registered");

    // `fire` mirrors panel.onMessage's real signature — void, fire-and-forget —
    // so its async work (findFiles/searchRanked/showQuickPick/cacheFile) is
    // only OBSERVABLE after letting the microtask queue drain, same as the
    // "route every known message type" test above does for submitAsk.
    fire({ type: "openAttachPicker" });
    await waitForConnect();
    await waitForConnect();
    const afterAttach = lastAttachments(f);
    const id = afterAttach?.chips[0]?.id;
    expect(id).toBeTruthy();

    fire({ type: "detachContext", id });
    await waitForConnect();
    const afterDetach = lastAttachments(f);
    expect(afterDetach?.chips).toHaveLength(0);
  });

  // Before this fix, `openAttachPicker: () => attachPicker()` had no
  // try/catch, and panel.onMessage's caller `void`-s the handler's promise —
  // a thrown findFiles (a very large or virtual workspace can throw rather
  // than reject gracefully) left the Attach button doing nothing at all: no
  // message, no log. `onSubmitAsk` right next door already guards this;
  // mirrored here.
  test("openAttachPicker webview message logs rather than swallowing when the picker throws", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      openClient: makeFakeClient({
        askStream: doneAskStream(),
        searchRanked: async () => [],
      } as unknown as Partial<ClientLike>),
      inputBoxAnswers: ["hi"],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.ask")();
    const fire = f.webviewMessageHandlers[0];
    if (fire === undefined) throw new Error("no webview message handler registered");

    (f.deps.workspace.findFiles as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      throw new Error("workspace too large to enumerate");
    });

    expect(() => fire({ type: "openAttachPicker" })).not.toThrow();
    await waitForConnect();
    await waitForConnect();
    expect(
      f.outputAppendLines.some(
        (l) => l.includes("openAttachPicker failed") && l.includes("too large"),
      ),
    ).toBe(true);
  });

  // `attachments.ts` promises a secret-shaped path is "never even read" — the
  // picker's file branch called cacheFile() BEFORE attaching, reading a
  // picked .env's bytes into the extension host even though the assembler
  // would refuse to send them. No bytes left the process, but the comment
  // and the behaviour disagreed; this proves the read itself is skipped.
  test("nimbus.attachContext never reads a secret-shaped file picked from the list", async () => {
    const openTextDocument = vi.fn(async () => ({
      getText: () => "SECRET=1",
      uri: { fsPath: "/home/dev/proj/.env" },
    }));
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/.env" }],
      openClient: makeFakeClient({ searchRanked: async () => [] } as never),
      quickPickAnswers: [
        { label: "$(file) .env", pickKind: "file", path: ".env", fsPath: "/home/dev/proj/.env" },
      ],
    });
    f.deps.workspace.openTextDocument = openTextDocument;
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();

    expect(openTextDocument).not.toHaveBeenCalled();
    // Still attached (and still correctly refused by the assembler) — this
    // is about the READ, not about whether the chip shows up.
    const posted = lastAttachments(f);
    expect(posted?.chips[0]?.label).toBe(".env");
    expect(posted?.chips[0]?.state).toBe("refused");
  });

  // When a chat controller already exists, ensureChatController() returns it
  // WITHOUT calling createOrReveal() — so an attach from the editor context
  // menu, with the Nimbus tab in a background group, used to look like
  // nothing happened.
  test("nimbus.attachSelectionToAsk reveals the panel even when the controller already exists", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      openClient: makeFakeClient({ askStream: doneAskStream() } as unknown as Partial<ClientLike>),
      inputBoxAnswers: ["hi"],
      activeEditor: {
        text: "line0\nline1\n",
        selectionText: "line1",
        empty: false,
        startLine: 1,
        endLine: 1,
        fileName: "/home/dev/proj/src/a.ts",
      },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.ask")(); // creates the controller (and reveals once)
    const revealedAfterCreate = f.panelRevealedCount;

    cmd(f, "nimbus.attachSelectionToAsk")();
    await waitForConnect();

    expect(f.panelRevealedCount).toBeGreaterThan(revealedAfterCreate);
  });
});
