// Attaching a selection, an enclosing function or an Index row to Ask.

import { describe, expect, test, vi } from "vitest";
import { activateWithDeps } from "../../../src/extension.js";
import { commands as stubCommands } from "../vscode-stub.js";
import { cmd, makeFixture, waitForConnect } from "./activation-fixture.js";
import { lastAttachments } from "./attachment-messages.js";
import { doneAskStream } from "./fake-ask-stream.js";
import { type ClientLike, makeFakeClient } from "./fake-gateway-client.js";

describe("activateWithDeps", () => {
  test("nimbus.attachSelectionToAsk captures the selection text and 1-based line range", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      activeEditor: {
        text: "line0\nline1\nline2\nline3\n",
        selectionText: "line1\nline2",
        empty: false,
        startLine: 1,
        endLine: 2,
        fileName: "/home/dev/proj/src/a.ts",
      },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.attachSelectionToAsk")();
    await waitForConnect();

    const posted = lastAttachments(f);
    expect(posted?.chips[0]?.label).toBe("src/a.ts");
    expect(posted?.chips[0]?.detail).toContain("lines 2-3");
  });

  describe("the Ask Nimbus lens", () => {
    const TEXT = "\n\n\nfunction f() {\n  return 1;\n}\n";
    const SYMBOLS = [
      { name: "f", kind: 11, range: { start: { line: 3 }, end: { line: 5 } }, children: [] },
    ];

    test("Attach Enclosing Function refuses a document that is not on disk", async () => {
      const f = makeFixture({ activeEditor: { text: TEXT, line: 4, scheme: "untitled" } });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.attachEnclosingFunctionToAsk")();
      expect(f.errorMessages).toContain("Nimbus: only files on disk can be attached this way.");
    });

    // The same chip the selection test above asserts: one-based lines, a
    // repo-relative path — the lens and the selection share one attach helper.
    test("Attach Enclosing Function attaches the function, one-based", async () => {
      const run = vi.spyOn(stubCommands, "executeCommand").mockResolvedValue(SYMBOLS as never);
      try {
        const f = makeFixture({
          workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
          activeEditor: { text: TEXT, line: 4, fileName: "/home/dev/proj/src/a.ts" },
          // The open buffer, as openTextDocument returns it for an open file —
          // what the post-lookup consistency check re-reads by path.
          fileContents: { "/home/dev/proj/src/a.ts": TEXT },
        });
        activateWithDeps(f.ctx, f.deps);
        await waitForConnect();
        await cmd(f, "nimbus.attachEnclosingFunctionToAsk")();
        await waitForConnect();
        const posted = lastAttachments(f);
        expect(posted?.chips[0]?.label).toBe("src/a.ts");
        expect(posted?.chips[0]?.detail).toContain("lines 4-6");
      } finally {
        run.mockRestore();
      }
    });

    test("a lens click attaches the function from the live document", async () => {
      const run = vi.spyOn(stubCommands, "executeCommand").mockResolvedValue(SYMBOLS as never);
      try {
        const f = makeFixture({
          workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
          fileContents: { "/home/dev/proj/src/a.ts": TEXT },
        });
        activateWithDeps(f.ctx, f.deps);
        await waitForConnect();
        await cmd(
          f,
          "nimbus.attachFunctionToAsk",
        )({
          path: "/home/dev/proj/src/a.ts",
          name: "f",
          kind: "function",
          container: "",
          startLine: 3,
          endLine: 5,
        });
        await waitForConnect();
        const posted = lastAttachments(f);
        expect(posted?.chips[0]?.label).toBe("src/a.ts");
        expect(posted?.chips[0]?.detail).toContain("lines 4-6");
      } finally {
        run.mockRestore();
      }
    });
  });

  test("nimbus.attachSelectionToAsk errors when there is no selection", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.attachSelectionToAsk")();
    expect(f.errorMessages.some((m) => m.includes("select text first"))).toBe(true);
  });

  // The tree row never carries a snippet at all (NimbusItem has no such
  // field) — attachIndexItem must fetch one via a NAMED searchRanked lookup,
  // matched on indexPrimaryKey, before falling back to metadata. Proven at
  // the CONTENT level (not just chip state) by actually sending a turn and
  // reading what askStream received — the wire "attachments" message never
  // carries the raw block, only label/detail/state/chars.
  test("nimbus.attachIndexItemToAsk fetches a semantic snippet via a named searchRanked lookup", async () => {
    const askStream = doneAskStream();
    const searchRanked = vi.fn(async (p: { name?: string; limit?: number }) => {
      if (p.name === "Q3 Deck") {
        return [
          {
            name: "Q3 Deck",
            service: "gdrive",
            indexPrimaryKey: "a",
            itemType: "file",
            semanticSnippet: "Quarterly revenue is up 12% year over year.",
          },
        ];
      }
      return [];
    });
    const f = makeFixture({
      openClient: makeFakeClient({ askStream, searchRanked } as unknown as Partial<ClientLike>),
      inputBoxAnswers: ["hi"],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(
      f,
      "nimbus.attachIndexItemToAsk",
    )({
      label: "Q3 Deck",
      contextValue: "nimbusIndexItem",
      payload: { id: "a", name: "Q3 Deck", service: "gdrive", itemType: "file" },
    });

    expect(searchRanked).toHaveBeenCalledWith({ name: "Q3 Deck", limit: expect.any(Number) });
    const posted = lastAttachments(f);
    expect(posted?.chips[0]?.label).toBe("Q3 Deck");
    expect(posted?.chips[0]?.state).toBe("sent");

    // The fetched snippet, not a metadata block, is what actually left.
    await cmd(f, "nimbus.ask")();
    const sent = (askStream.mock.calls[0]?.[0] as string | undefined) ?? "";
    expect(sent).toContain("Quarterly revenue is up 12% year over year.");
  });

  // Nothing in the index matches by name (or the match has no
  // semanticSnippet either) — attachIndexItem must fall back to a NEUTRAL
  // metadata block rather than attaching emptiness. Proven by checking the
  // block that actually reaches askStream contains the item's own name and
  // service, so "we attached something" cannot pass while the block is
  // blank — and that it carries no imperative, since it is prepended AHEAD
  // of the user's own typed question and must not upstage it.
  test("nimbus.attachIndexItemToAsk falls back to a metadata block when no snippet can be found", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      openClient: makeFakeClient({
        askStream,
        searchRanked: async () => [],
      } as unknown as Partial<ClientLike>),
      inputBoxAnswers: ["hi"],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(
      f,
      "nimbus.attachIndexItemToAsk",
    )({
      label: "Q3 Deck",
      contextValue: "nimbusIndexItem",
      payload: { id: "a", name: "Q3 Deck", service: "gdrive", itemType: "file" },
    });

    const posted = lastAttachments(f);
    expect(posted?.chips[0]?.label).toBe("Q3 Deck");
    // A metadata block is real content, not emptiness — the assembler sends
    // it, it does not refuse it as unreadable.
    expect(posted?.chips[0]?.state).toBe("sent");

    await cmd(f, "nimbus.ask")();
    const sent = (askStream.mock.calls[0]?.[0] as string | undefined) ?? "";
    expect(sent).toContain("Q3 Deck");
    expect(sent).toContain("gdrive");
    // Not buildAskPrompt's imperative: the user's own typed question ("hi")
    // must read as the instruction, not have one prepended ahead of it.
    expect(sent).not.toContain("Tell me about");
  });

  test("nimbus.attachIndexItemToAsk refuses a secret-shaped item with a warning, never attaching it", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(
      f,
      "nimbus.attachIndexItemToAsk",
    )({
      label: ".env.production",
      contextValue: "nimbusIndexItem",
      payload: { id: "a", name: ".env.production", service: "local_files" },
    });
    await waitForConnect();

    expect(f.warnMessages.some((m) => m.includes(".env.production") && m.includes("secret"))).toBe(
      true,
    );
    expect(lastAttachments(f)).toBeUndefined();
  });

  test("nimbus.attachIndexItemToAsk is a no-op for a node without a payload", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.attachIndexItemToAsk")({ label: "x", contextValue: "nimbusIndexItem" });
    await waitForConnect();
    expect(lastAttachments(f)).toBeUndefined();
  });
});
