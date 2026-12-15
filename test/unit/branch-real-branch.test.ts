import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { HOVER_COMMANDS } from "../../src/branch/card.js";
import { createStepPresenter, registerBranchHover } from "../../src/branch/real-branch.js";
import {
  commands,
  Hover,
  languages,
  MarkdownString,
  Position,
  Range,
  TextEditorRevealType,
  window,
  workspace,
} from "./vscode-stub.js";

// real-branch.ts is the walkthrough's vscode glue. What it guarantees that the
// pure modules cannot: reviewer text reaches the hover only as escaped text in
// an untrusted part, the trusted part is trusted for the walkthrough's commands
// alone, the step's line is clamped into the real document, and the decoration
// never lingers on an editor the step has left.

const log = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};

function fakeEditor(lineCount: number, isDirty = false) {
  const document = {
    lineCount,
    isDirty,
    lineAt: (n: number) => ({ range: new Range(new Position(n, 0), new Position(n, 7)) }),
  };
  return {
    document,
    selection: undefined as unknown,
    revealRange: vi.fn(),
    setDecorations: vi.fn(),
  };
}

type Editor = ReturnType<typeof fakeEditor>;

function openEditors(...editors: Editor[]) {
  const queue = [...editors];
  vi.spyOn(workspace, "openTextDocument").mockImplementation(async (uri: unknown) => ({ uri }));
  vi.spyOn(window, "showTextDocument").mockImplementation(async () => {
    const next = queue.shift();
    if (next === undefined) throw new Error("no editor queued");
    return next as never;
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("registerBranchHover", () => {
  beforeEach(() => {
    languages.lastHoverProvider = undefined;
  });

  const CARD = {
    text: ["Ada · just now · src/a.ts L3 · comment 1 of 2", "see [x](command:evil.run) <b>hi</b>"],
    actions:
      "[Mark handled](command:nimbus.branch.markHandled?x) · [Next →](command:nimbus.branch.nextComment)",
  };

  function drive(card: Parameters<typeof registerBranchHover>[0]) {
    registerBranchHover(card);
    const provider = languages.lastHoverProvider;
    if (provider === undefined) throw new Error("no hover provider was registered");
    return provider;
  }

  const doc = (fsPath: string) => ({ uri: { fsPath } });

  test("registers for file-scheme documents only", () => {
    drive(() => undefined);
    expect(languages.lastHoverSelector).toEqual({ scheme: "file" });
  });

  test("asks for the card at the hovered file and zero-based line", async () => {
    const seen: unknown[] = [];
    const provider = drive((absPath, line0) => {
      seen.push([absPath, line0]);
      return undefined;
    });
    expect(await provider.provideHover(doc("/r/src/a.ts"), { line: 2 }, undefined)).toBeUndefined();
    expect(seen).toEqual([["/r/src/a.ts", 2]]);
  });

  test("reviewer text lands escaped in an untrusted part", async () => {
    const provider = drive(() => CARD);
    const hover = (await provider.provideHover(doc("/r/a.ts"), { line: 2 }, undefined)) as Hover;
    expect(hover).toBeInstanceOf(Hover);
    const [untrusted] = hover.contents as MarkdownString[];
    expect(untrusted).toBeInstanceOf(MarkdownString);
    expect(untrusted?.isTrusted).toBeFalsy();
    expect(untrusted?.supportHtml).toBe(false);
    expect(untrusted?.value).toContain("\\[x\\]\\(command:evil.run\\)");
    expect(untrusted?.value).not.toContain("[x](command:");
  });

  test("the actions part is trusted for the walkthrough's commands only, without HTML", async () => {
    const provider = drive(() => CARD);
    const hover = (await provider.provideHover(doc("/r/a.ts"), { line: 2 }, undefined)) as Hover;
    const parts = hover.contents as MarkdownString[];
    expect(parts).toHaveLength(2);
    const actions = parts[1];
    expect(actions?.value).toBe(CARD.actions);
    expect(actions?.isTrusted).toEqual({ enabledCommands: HOVER_COMMANDS });
    expect(actions?.supportHtml).toBe(false);
  });
});

describe("createStepPresenter", () => {
  beforeEach(() => {
    window.visibleEditorListeners.length = 0;
  });

  test("reveal clamps a line past the end, selects it and reveals it centered", async () => {
    const editor = fakeEditor(10);
    openEditors(editor);
    const p = createStepPresenter(log);
    expect(await p.reveal("/r/a.ts", 500)).toEqual({ line0: 9, clamped: true, dirty: false });
    expect(editor.selection).toMatchObject({ anchor: { line: 9 }, active: { line: 9 } });
    expect(editor.revealRange.mock.calls[0]?.[1]).toBe(TextEditorRevealType.InCenter);
    expect(editor.setDecorations).toHaveBeenCalledTimes(1);
    expect(editor.setDecorations.mock.calls[0]?.[1]).toHaveLength(1);
    p.dispose();
  });

  test("reveal reports an in-range line unclamped, and a dirty buffer", async () => {
    openEditors(fakeEditor(10, true));
    const p = createStepPresenter(log);
    expect(await p.reveal("/r/a.ts", 3)).toEqual({ line0: 2, clamped: false, dirty: true });
    p.dispose();
  });

  test("a file that will not open is reported missing", async () => {
    vi.spyOn(workspace, "openTextDocument").mockRejectedValue(new Error("ENOENT"));
    const p = createStepPresenter(log);
    expect(await p.reveal("/r/gone.ts", 1)).toEqual({ missing: true });
    p.dispose();
  });

  test("the decoration moves off the editor that last held it", async () => {
    const a = fakeEditor(10);
    const b = fakeEditor(10);
    openEditors(a, b);
    const p = createStepPresenter(log);
    await p.reveal("/r/a.ts", 1);
    await p.reveal("/r/b.ts", 2);
    expect(a.setDecorations.mock.calls.at(-1)?.[1]).toEqual([]);
    expect(b.setDecorations.mock.calls.at(-1)?.[1]).toHaveLength(1);
    p.clear();
    expect(b.setDecorations.mock.calls.at(-1)?.[1]).toEqual([]);
    p.dispose();
  });

  test("an editor no longer visible is forgotten, not reached into", async () => {
    const a = fakeEditor(10);
    const b = fakeEditor(10);
    openEditors(a, b);
    const p = createStepPresenter(log);
    await p.reveal("/r/a.ts", 1);
    for (const l of window.visibleEditorListeners) l([]);
    await p.reveal("/r/b.ts", 1);
    expect(a.setDecorations).toHaveBeenCalledTimes(1);
    p.dispose();
  });

  test("showHover runs VS Code's own show-hover command", async () => {
    const run = vi.spyOn(commands, "executeCommand");
    const p = createStepPresenter(log);
    await p.showHover();
    expect(run).toHaveBeenCalledWith("editor.action.showHover");
    p.dispose();
  });

  test("showDocument serves a title carrying '?' and '#', keyed by sequence", async () => {
    const register = vi.spyOn(workspace, "registerTextDocumentContentProvider");
    const opened = vi.spyOn(workspace, "openTextDocument");
    const p = createStepPresenter(log);
    await p.showDocument("Why? #42.md", "THREAD BODY");
    const [scheme, provider] = register.mock.calls[0] as unknown as [
      string,
      { provideTextDocumentContent(uri: { path: string }): string },
    ];
    expect(scheme.startsWith("nimbus-review")).toBe(true);
    const uri = opened.mock.calls[0]?.[0] as { path: string; scheme: string };
    expect(uri.scheme).toBe(scheme);
    // Uri.from keeps '?' and '#' in the path, so the tab keeps its whole name.
    expect(uri.path).toBe("/1/Why? #42.md");
    expect(provider.provideTextDocumentContent(uri)).toBe("THREAD BODY");
    p.dispose();
  });

  test("showDocument swallows a failed open and logs it at debug", async () => {
    vi.spyOn(workspace, "openTextDocument").mockRejectedValue(new Error("no such scheme"));
    const debug = vi.fn();
    const p = createStepPresenter({ ...log, debug });
    await expect(p.showDocument("Review thread.txt", "x")).resolves.toBeUndefined();
    expect(debug).toHaveBeenCalledWith(expect.stringContaining("no such scheme"));
    p.dispose();
  });

  test("showDocument keeps only the newest ten documents", async () => {
    const register = vi.spyOn(workspace, "registerTextDocumentContentProvider");
    const p = createStepPresenter(log);
    for (let i = 1; i <= 11; i++) await p.showDocument("Review thread.txt", `BODY ${i}`);
    expect(register).toHaveBeenCalledTimes(1);
    const provider = register.mock.calls[0]?.[1] as {
      provideTextDocumentContent(uri: { path: string }): string;
    };
    expect(provider.provideTextDocumentContent({ path: "/1/Review thread.txt" })).toBe("");
    expect(provider.provideTextDocumentContent({ path: "/11/Review thread.txt" })).toBe("BODY 11");
    p.dispose();
  });

  test("an editor that is still visible keeps its decoration until the step leaves it", async () => {
    const a = fakeEditor(10);
    openEditors(a);
    const p = createStepPresenter(log);
    await p.reveal("/r/a.ts", 1);
    for (const l of window.visibleEditorListeners) l([a]);
    p.clear();
    expect(a.setDecorations.mock.calls.at(-1)?.[1]).toEqual([]);
    expect(a.setDecorations).toHaveBeenCalledTimes(2);
    p.dispose();
  });

  test("clearing the decoration on an editor VS Code already disposed is logged, not thrown", () => {
    const a = fakeEditor(10);
    openEditors(a);
    const debug = vi.fn();
    const p = createStepPresenter({ ...log, debug });
    return p.reveal("/r/a.ts", 1).then(() => {
      a.setDecorations.mockImplementation(() => {
        throw new Error("editor disposed");
      });
      expect(() => p.clear()).not.toThrow();
      expect(debug).toHaveBeenCalledWith(expect.stringContaining("editor disposed"));
      p.dispose();
    });
  });

  test("showHover swallows a failing command and logs it at debug", async () => {
    vi.spyOn(commands, "executeCommand").mockRejectedValue(new Error("no hover here"));
    const debug = vi.fn();
    const p = createStepPresenter({ ...log, debug });
    await expect(p.showHover()).resolves.toBeUndefined();
    expect(debug).toHaveBeenCalledWith(expect.stringContaining("no hover here"));
    p.dispose();
  });

  test("a document URI without a key segment serves empty text", async () => {
    const register = vi.spyOn(workspace, "registerTextDocumentContentProvider");
    const p = createStepPresenter(log);
    await p.showDocument("Review thread.txt", "BODY");
    const provider = register.mock.calls[0]?.[1] as {
      provideTextDocumentContent(uri: { path: string }): string;
    };
    expect(provider.provideTextDocumentContent({ path: "" })).toBe("");
    p.dispose();
  });

  test("dispose releases the decoration type, the listener and the provider", async () => {
    const disposeProvider = vi.fn();
    vi.spyOn(workspace, "registerTextDocumentContentProvider").mockReturnValue({
      dispose: disposeProvider,
    });
    const types: Array<{ disposed: boolean }> = [];
    const create = window.createTextEditorDecorationType;
    vi.spyOn(window, "createTextEditorDecorationType").mockImplementation((o: unknown) => {
      const t = create(o);
      types.push(t);
      return t;
    });
    const p = createStepPresenter(log);
    await p.showDocument("Review thread.txt", "x");
    expect(window.visibleEditorListeners).toHaveLength(1);
    expect((types[0] as { options?: unknown } | undefined)?.options).toEqual({
      isWholeLine: true,
      backgroundColor: { id: "editor.rangeHighlightBackground" },
      overviewRulerColor: { id: "editorOverviewRuler.infoForeground" },
    });
    p.dispose();
    expect(types[0]?.disposed).toBe(true);
    expect(window.visibleEditorListeners).toHaveLength(0);
    expect(disposeProvider).toHaveBeenCalledTimes(1);
  });
});
