// Attaching by mention, by the active-file suggestion and by drop.

import { describe, expect, test, vi } from "vitest";
import type { TextEditorLike } from "../../../src/vscode-shim.js";
import { cmd, flush } from "./activation-fixture.js";
import {
  chips,
  FILE_A,
  FILE_B,
  INDEX_ITEM,
  keyFor,
  ofType,
  openChatPanel,
  PROJECT_ROOT,
} from "./attach-entry-fixture.js";
import { makeFakeClient } from "./fake-gateway-client.js";

describe("faster attaching: mentions, suggestion, drop", () => {
  test("mentionQuery message posts mentionResults", async () => {
    const { f, fire } = await openChatPanel();
    fire({ type: "mentionQuery", seq: 1, query: "Q3" });
    await flush();
    const res = ofType(f, "mentionResults").at(-1) as
      | { seq: number; items: Array<{ kind: string; label: string }>; indexState: string }
      | undefined;
    expect(res?.seq).toBe(1);
    expect(res?.indexState).toBe("ok");
    expect(res?.items.some((i) => i.kind === "index" && i.label === "Q3 Deck")).toBe(true);
    expect(f.deps.workspace.findFiles).toHaveBeenCalledWith(
      "**/*",
      "**/{node_modules,dist,out,build,.git,coverage}/**",
      5000,
    );

    fire({ type: "mentionQuery", seq: 2, query: "" });
    await flush();
    const files = ofType(f, "mentionResults").at(-1) as
      | { items: Array<{ label: string }> }
      | undefined;
    expect(files?.items.map((i) => i.label)).toEqual(["src/a.ts", "src/b.ts"]);
  });

  test("mentionQuery with a non-integer seq is ignored", async () => {
    const { f, fire } = await openChatPanel();
    fire({ type: "mentionQuery", seq: 1.5, query: "a" });
    fire({ type: "mentionQuery", seq: "1", query: "a" });
    fire({ type: "mentionQuery", seq: -1, query: "a" });
    fire({ type: "mentionQuery", seq: Number.POSITIVE_INFINITY, query: "a" });
    fire({ type: "mentionQuery", seq: 1, query: 42 });
    fire({ type: "mentionQuery", seq: 1 });
    await flush();
    expect(ofType(f, "mentionResults")).toEqual([]);
  });

  test("mentionPick message attaches the picked file", async () => {
    const { f, fire } = await openChatPanel();
    fire({ type: "mentionQuery", seq: 1, query: "" });
    await flush();
    fire({ type: "mentionPick", key: 42 }); // not a string: ignored
    fire({ type: "mentionPick", key: keyFor(f, "src/b.ts") });
    await flush();
    expect(chips(f).map((c) => c.label)).toEqual(["src/b.ts"]);
    expect(f.fsRealpath).toHaveBeenCalledWith(FILE_B);
  });

  test("ready posts a suggestion for the active file", async () => {
    const { f, fire } = await openChatPanel({ activeEditor: { text: "", fileName: FILE_A } });
    fire({ type: "ready" });
    await flush();
    const s = ofType(f, "suggestion").at(-1) as
      | { gen: number; chip?: { label: string } }
      | undefined;
    expect(s?.chip).toEqual({ label: "src/a.ts" });
  });

  test("acceptSuggestion message attaches the active file, and the suggestion then clears", async () => {
    const { f, fire } = await openChatPanel({ activeEditor: { text: "", fileName: FILE_A } });
    fire({ type: "ready" });
    await flush();
    const s = ofType(f, "suggestion").at(-1) as { gen: number } | undefined;
    if (s === undefined) throw new Error("no suggestion posted");
    fire({ type: "acceptSuggestion", gen: String(s.gen) }); // wrong type: ignored
    fire({ type: "acceptSuggestion", gen: s.gen + 0.5 }); // not an integer: ignored
    await flush();
    expect(chips(f)).toEqual([]);
    fire({ type: "acceptSuggestion", gen: s.gen });
    await flush();
    expect(chips(f).map((c) => c.label)).toEqual(["src/a.ts"]);
    // onAttachmentsChanged → postSuggestion: the file is attached now, so the
    // newest suggestion carries no chip.
    const after = ofType(f, "suggestion").at(-1) as { chip?: unknown } | undefined;
    expect(after).toBeDefined();
    expect(after && "chip" in after).toBe(false);
  });

  test("the suggestion follows file editors and ignores undefined and non-file ones", async () => {
    const { f, fire } = await openChatPanel({ activeEditor: { text: "", fileName: FILE_A } });
    const win = f.deps.window as { activeTextEditor: TextEditorLike | undefined };
    const base = win.activeTextEditor;
    if (base === undefined) throw new Error("no editor");
    const editorFor = (fileName: string, scheme: string): TextEditorLike => {
      return { ...base, document: { ...base.document, fileName, uri: { scheme } } };
    };
    const lastLabel = (): string | undefined =>
      (ofType(f, "suggestion").at(-1) as { chip?: { label: string } } | undefined)?.chip?.label;

    win.activeTextEditor = editorFor(FILE_B, "file");
    f.fireActiveEditorChange();
    expect(lastLabel()).toBe("src/b.ts");
    win.activeTextEditor = undefined; // the chat webview took focus
    f.fireActiveEditorChange();
    win.activeTextEditor = editorFor("Untitled-1", "untitled");
    f.fireActiveEditorChange();
    fire({ type: "ready" });
    await flush();
    expect(lastLabel()).toBe("src/b.ts");

    f.fireDocumentClosed({ uri: { fsPath: FILE_B, scheme: "file" } });
    expect(lastLabel()).toBeUndefined();
  });

  test("dropFiles with a malformed URI does not throw and attaches the valid ones", async () => {
    const { f, fire } = await openChatPanel();
    expect(() =>
      fire({
        type: "dropFiles",
        uris: [
          `file://${FILE_A}`,
          "no scheme here",
          42,
          `file://${PROJECT_ROOT}/${"x".repeat(2100)}`,
        ],
      }),
    ).not.toThrow();
    await flush();
    expect(chips(f).map((c) => c.label)).toEqual(["src/a.ts"]);
    expect(f.infoMessages.length).toBeGreaterThan(0);

    fire({ type: "dropFiles", uris: `file://${FILE_B}` }); // not an array: ignored
    await flush();
    expect(chips(f).map((c) => c.label)).toEqual(["src/a.ts"]);
  });

  test("dropFiles with 25 entries handles 20", async () => {
    const { f, fire } = await openChatPanel();
    const uris = Array.from({ length: 25 }, (_, i) => `file://${PROJECT_ROOT}/f${i}.ts`);
    fire({ type: "dropFiles", uris });
    await flush();
    await flush();
    expect(chips(f)).toHaveLength(20);
    expect(f.fsRealpath).not.toHaveBeenCalledWith(`${PROJECT_ROOT}/f20.ts`);
  });

  test("attach picker picks the same file twice: one chip", async () => {
    const pick = {
      label: "$(file) src/a.ts",
      pickKind: "file" as const,
      path: "src/a.ts",
      fsPath: FILE_A,
    };
    const { f } = await openChatPanel({ quickPickAnswers: [pick, pick] });
    await cmd(f, "nimbus.attachContext")();
    await cmd(f, "nimbus.attachContext")();
    expect(chips(f).map((c) => c.label)).toEqual(["src/a.ts"]);
  });

  test("attaching an already-attached index item makes no searchRanked call", async () => {
    const searchRanked = vi.fn(async (_p: { name?: string; limit?: number }) => []);
    const { f } = await openChatPanel({ openClient: makeFakeClient({ searchRanked } as never) });
    const row = { label: "Q3 Deck", contextValue: "nimbusIndexItem", payload: INDEX_ITEM };
    await cmd(f, "nimbus.attachIndexItemToAsk")(row);
    expect(searchRanked).toHaveBeenCalledTimes(1);
    const revealed = f.panelRevealedCount;
    await cmd(f, "nimbus.attachIndexItemToAsk")(row);
    expect(searchRanked).toHaveBeenCalledTimes(1);
    expect(chips(f)).toHaveLength(1);
    // A duplicate still reveals, so the attach never looks like it did nothing.
    expect(f.panelRevealedCount).toBe(revealed + 1);
  });

  test("New Conversation and open session reset mention keys", async () => {
    const { f, fire } = await openChatPanel();
    fire({ type: "mentionQuery", seq: 5, query: "" });
    await flush();
    const key = keyFor(f, "src/a.ts");
    await cmd(f, "nimbus.newConversation")();
    fire({ type: "mentionPick", key });
    await flush();
    expect(chips(f)).toEqual([]);
    // The seq counter reset too: a low seq is answered again.
    fire({ type: "mentionQuery", seq: 1, query: "" });
    await flush();
    expect((ofType(f, "mentionResults").at(-1) as unknown as { seq: number }).seq).toBe(1);

    const key2 = keyFor(f, "src/a.ts");
    await cmd(f, "nimbus.openSession")("sess-1");
    fire({ type: "mentionPick", key: key2 });
    await flush();
    expect(chips(f)).toEqual([]);

    fire({ type: "mentionQuery", seq: 1, query: "" });
    await flush();
    const key3 = keyFor(f, "src/a.ts");
    f.disposeChatPanel();
    fire({ type: "mentionPick", key: key3 });
    await flush();
    expect(f.fsRealpath).not.toHaveBeenCalledWith(FILE_A);
  });

  test("open agent chat resets mention keys", async () => {
    const { f, fire } = await openChatPanel();
    fire({ type: "mentionQuery", seq: 1, query: "" });
    await flush();
    const key = keyFor(f, "src/a.ts");
    await cmd(f, "nimbus.openAgentChat")({ id: "coder", label: "Coder" });
    fire({ type: "mentionPick", key });
    await flush();
    expect(chips(f)).toEqual([]);
  });
});
