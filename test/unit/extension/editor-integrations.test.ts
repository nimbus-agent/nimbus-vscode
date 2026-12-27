// Hover blame, diagnostic actions and the context panel reaching the Gateway.

import { describe, expect, test, vi } from "vitest";
import { window as vscodeWindow } from "vscode";
import { DIAGNOSTIC_COMMANDS } from "../../../src/diagnostics/actions.js";
import { activateWithDeps } from "../../../src/extension.js";
import {
  Hover,
  MarkdownString,
  languages as stubLanguages,
  window as stubWindow,
  workspace as stubWorkspace,
} from "../vscode-stub.js";
import {
  type Captured,
  cmd,
  flush,
  makeFixture,
  teardown,
  waitForConnect,
} from "./activation-fixture.js";
import { disconnectedClient, makeFakeClient } from "./fake-gateway-client.js";

describe("editor integrations reach the Gateway through extension.ts", () => {
  const hoverDoc = (fsPath: string) => ({ uri: { fsPath, toString: () => `file://${fsPath}` } });
  const NOT_YET_SETTLED = { isCancellationRequested: false };

  test("the blame hover asks the raw client about the hovered line, repo-relative and one-based", async () => {
    const agentsWhyPeek = vi.fn(async () => ({
      subject: null,
      author: "Ada",
      authorEmail: null,
      commitSha: "abcdef1234567",
      committedAt: null,
      commitSubject: "fix: clear the retry loop",
      pr: null,
      ticket: null,
      hasMore: false,
    }));
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      openClient: makeFakeClient({ agentsWhyPeek } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = stubLanguages.lastHoverProvider;
    if (provider === undefined) throw new Error("no hover provider registered");
    vi.useFakeTimers();
    try {
      const pending = provider.provideHover(
        hoverDoc("/home/dev/proj/src/a.ts"),
        { line: 41 },
        NOT_YET_SETTLED,
      );
      // The hover waits for the cursor to settle before it asks anything.
      await vi.advanceTimersByTimeAsync(150);
      const hover = await pending;
      expect(agentsWhyPeek).toHaveBeenCalledWith({ ref: "src/a.ts", line: 42 });
      expect(hover).toBeInstanceOf(Hover);
      const contents = (hover as Hover).contents;
      const [facts] = contents as MarkdownString[];
      expect(facts).toBeInstanceOf(MarkdownString);
      const md = facts?.value;
      expect(md).toContain("**Ada**");
      expect(md).toContain("fix: clear the retry loop");
    } finally {
      vi.useRealTimers();
    }
  });

  test("the blame hover stays silent while disconnected, and when switched off", async () => {
    const f = makeFixture({ cfg: { logLevel: "debug" }, openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = stubLanguages.lastHoverProvider;
    if (provider === undefined) throw new Error("no hover provider registered");
    vi.useFakeTimers();
    try {
      const pending = provider.provideHover(hoverDoc("/r/a.ts"), { line: 0 }, NOT_YET_SETTLED);
      await vi.advanceTimersByTimeAsync(150);
      expect(await pending).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
    expect(
      f.outputAppendLines.some((l) =>
        l.includes("whyPeek hover failed: Nimbus: not connected to the Gateway."),
      ),
    ).toBe(true);
    teardown(f);

    const agentsWhyPeek = vi.fn();
    const off = makeFixture({
      cfg: { "briefs.showHoverBlame": false },
      openClient: makeFakeClient({ agentsWhyPeek } as never),
    });
    activateWithDeps(off.ctx, off.deps);
    await waitForConnect();
    const offProvider = stubLanguages.lastHoverProvider;
    expect(
      await offProvider?.provideHover(hoverDoc("/r/a.ts"), { line: 0 }, NOT_YET_SETTLED),
    ).toBeUndefined();
    expect(agentsWhyPeek).not.toHaveBeenCalled();
  });

  describe("diagnostic code actions", () => {
    const TEXT = "const a = 1;\nconst x = maybe();\nx.go();\n";
    const FILE = "/home/dev/proj/src/a.ts";
    const diagnostic = {
      message: "Object is possibly 'undefined'.",
      severity: 0,
      source: "ts",
      code: 2532,
      range: { start: { line: 1, character: 10 }, end: { line: 1, character: 17 } },
    };
    const document = { fileName: FILE, languageId: "typescript", getText: () => TEXT };

    // The argument the lightbulb would hand each command, built by the real
    // provider from the real document — not hand-written here.
    function offeredArg(): unknown {
      const provider = stubLanguages.lastCodeActionsProvider;
      if (provider === undefined) throw new Error("no code actions provider registered");
      const actions = provider.provideCodeActions(document, diagnostic.range, {
        diagnostics: [diagnostic],
      });
      const arg = actions?.[0]?.command?.arguments?.[0];
      if (arg === undefined) throw new Error("no diagnostic action was offered");
      return arg;
    }

    test("an explain action is offered and runs through the gate with the configured agent", async () => {
      const agentInvoke = vi.fn(async (_input: string, _opts: unknown) => ({
        reply: "`maybe()` can return undefined.",
      }));
      const f = makeFixture({
        cfg: { askAgent: "ops" },
        openClient: makeFakeClient({ agentInvoke } as never),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const arg = offeredArg() as { query: string; documentPath: string; fullText: string };
      expect(arg.documentPath).toBe(FILE);
      expect(arg.fullText).toBe(TEXT);
      expect(arg.query.length).toBeGreaterThan(0);
      await cmd(f, DIAGNOSTIC_COMMANDS.explain)(arg);
      expect(agentInvoke).toHaveBeenCalledTimes(1);
      expect(agentInvoke.mock.calls[0]?.[1]).toEqual({ stream: false, agent: "ops" });
      expect(f.openedDocs).toEqual([
        { title: "Nimbus explanation.md", content: "`maybe()` can return undefined." },
      ]);
    });

    test("a fix re-reads the open document by its path and diffs against it", async () => {
      const agentInvoke = vi.fn(async () => ({ reply: "```ts\nconst x = maybe() ?? 0;\n```" }));
      const diffs: Array<{ left: string; right: string }> = [];
      const f = makeFixture({ openClient: makeFakeClient({ agentInvoke } as never) });
      f.deps.workspace.textDocuments = [
        { uri: { fsPath: FILE, scheme: "file" }, isDirty: false, getText: () => TEXT },
      ];
      f.deps.openDiff = async (o) => {
        diffs.push({ left: o.left, right: o.right });
      };
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, DIAGNOSTIC_COMMANDS.fix)(offeredArg());
      expect(diffs).toEqual([
        { left: TEXT, right: "const a = 1;\nconst x = maybe() ?? 0;\nx.go();\n" },
      ]);
      expect(f.warnMessages.filter((m) => m.includes("not open"))).toEqual([]);
    });

    test("prior occurrences opens the index search seeded with the diagnostic's query", async () => {
      const searchRanked = vi.fn(async () => []);
      const f = makeFixture({ openClient: makeFakeClient({ searchRanked } as never) });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const arg = offeredArg() as { query: string };
      await cmd(f, DIAGNOSTIC_COMMANDS.priorOccurrences)(arg);
      expect(f.quickPicks).toHaveLength(1);
      expect(f.quickPicks[0]?.placeholder).toBe("Prior occurrences of this error");
      expect(f.quickPicks[0]?.value).toBe(arg.query);
    });

    test("while disconnected no action is offered, and a stale one says so instead of sending", async () => {
      const f = makeFixture({ openClient: makeFakeClient({ agentInvoke: vi.fn() } as never) });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const arg = offeredArg(); // captured while connected...
      const explain = deferredCommand(f, DIAGNOSTIC_COMMANDS.explain);
      teardown(f); // ...and then the client is gone
      const provider = stubLanguages.lastCodeActionsProvider;
      expect(
        provider?.provideCodeActions(document, diagnostic.range, { diagnostics: [diagnostic] }),
      ).toBeUndefined();
      await explain(arg);
      expect(f.errorMessages).toEqual(["Nimbus: not connected to Gateway."]);
      expect(f.openedDocs).toEqual([]);
    });
  });

  test("the context panel's two Gateway reads reach the raw client, with the configured limit", async () => {
    const registerSpy = vi.spyOn(vscodeWindow, "registerWebviewViewProvider");
    const agentsWhyPeek = vi.fn(async () => ({
      subject: null,
      author: "Ada",
      authorEmail: null,
      commitSha: null,
      committedAt: null,
      commitSubject: null,
      pr: null,
      ticket: null,
      hasMore: false,
    }));
    const searchRanked = vi.fn(async () => [
      { name: "neighbour.ts", service: "github", indexPrimaryKey: "gh:1", score: 1 },
    ]);
    const posted: Array<{ type?: string; section?: { id?: string } }> = [];
    let receive: (raw: unknown) => void = () => undefined;
    const view = {
      visible: true,
      webview: {
        options: undefined as unknown,
        html: "",
        cspSource: "vscode-resource:",
        asWebviewUri: (u: unknown) => ({ toString: () => `https://webview/${String(u)}` }),
        onDidReceiveMessage: (h: (raw: unknown) => void) => {
          receive = h;
          return { dispose: () => undefined };
        },
        postMessage: async (m: unknown) => {
          posted.push(m as { type?: string; section?: { id?: string } });
          return true;
        },
      },
      onDidChangeVisibility: () => ({ dispose: () => undefined }),
      onDidDispose: () => ({ dispose: () => undefined }),
    };
    stubWorkspace.workspaceFolders = [{ uri: { fsPath: "/home/dev/proj" } }];
    stubWindow.activeTextEditor = {
      document: {
        fileName: "/home/dev/proj/src/a.ts",
        uri: { scheme: "file", fsPath: "/home/dev/proj/src/a.ts" },
        languageId: "typescript",
        isDirty: false,
        getText: () => "",
        lineAt: () => ({ text: "", range: { end: {} } }),
      },
      selection: { isEmpty: true, active: { line: 3 }, start: { line: 3 }, end: { line: 3 } },
    };
    try {
      const f = makeFixture({
        cfg: { "search.limit": 7 },
        openClient: makeFakeClient({ agentsWhyPeek, searchRanked } as never),
      });
      activateWithDeps(f.ctx, f.deps);
      const call = registerSpy.mock.calls.find(([viewId]) => viewId === "nimbus.contextView");
      const provider = call?.[1] as { resolveWebviewView: (v: unknown) => void } | undefined;
      if (provider === undefined) throw new Error("the context view provider was not registered");
      provider.resolveWebviewView(view);
      await waitForConnect();
      await flush();
      receive({ type: "ready" });
      await flush();
      // Line 3 in the editor is line 4 on the wire; the path is repo-relative.
      expect(agentsWhyPeek).toHaveBeenCalledWith({ ref: "src/a.ts", line: 4 });
      expect(searchRanked).toHaveBeenCalledWith({ name: "src/a.ts", limit: 7 });
      const sections = posted.filter((m) => m.type === "section").map((m) => m.section?.id);
      expect(sections).toEqual(expect.arrayContaining(["blame", "related"]));
      teardown(f);
    } finally {
      stubWindow.activeTextEditor = undefined;
      stubWorkspace.workspaceFolders = undefined;
      registerSpy.mockRestore();
    }
  });
});

// A registered command handler, captured BEFORE teardown() unregisters it — so
// a test can invoke it in the state teardown leaves behind (client gone, the
// manager still reporting its last state), the way an in-flight UI event would.
function deferredCommand(f: Captured, id: string): (...args: unknown[]) => unknown {
  const h = f.commandHandlers.get(id);
  if (h !== undefined) return h;
  throw new Error(`command ${id} was not registered before teardown`);
}
