import { afterEach, describe, expect, test, vi } from "vitest";
import { openFileAt, registerContextView } from "../../src/context/real-context-view.js";
import * as vscode from "./vscode-stub.js";

// The host half of the row-action boundary, against the aliased vscode stub:
// what the webview is sent, and what an `act` it posts back may run.

interface FakeView {
  visible: boolean;
  posted: unknown[];
  send(message: unknown): void;
  hide(): void;
  dispose(): void;
}

function resolveView(): FakeView {
  let onMessage: ((m: unknown) => void) | undefined;
  let onVisibility: (() => void) | undefined;
  let onDispose: (() => void) | undefined;
  const fake: FakeView = {
    visible: true,
    posted: [],
    send: (m) => onMessage?.(m),
    hide: () => {
      fake.visible = false;
      onVisibility?.();
    },
    dispose: () => onDispose?.(),
  };
  const view = {
    get visible() {
      return fake.visible;
    },
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-resource:",
      asWebviewUri: (u: unknown) => u,
      postMessage: async (m: unknown) => {
        fake.posted.push(m);
        return true;
      },
      onDidReceiveMessage: (h: (m: unknown) => void) => {
        onMessage = h;
        return { dispose: () => undefined };
      },
    },
    onDidChangeVisibility: (h: () => void) => {
      onVisibility = h;
      return { dispose: () => undefined };
    },
    onDidDispose: (h: () => void) => {
      onDispose = h;
      return { dispose: () => undefined };
    },
  };
  const provider = vscode.window.lastWebviewViewProvider as {
    resolveWebviewView(v: unknown): void;
  };
  provider.resolveWebviewView(view);
  return fake;
}

let enabled = true;
const disposables: Array<{ dispose(): void }> = [];

function register(): void {
  enabled = true;
  disposables.push(
    registerContextView({
      log: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} },
      git: async () => undefined,
      client: () => undefined,
      connection: {
        current: () => ({ kind: "connected", socketPath: "s" }),
        onState: () => ({ dispose: () => undefined }),
      },
      searchLimit: () => 5,
      contextEnabled: () => enabled,
      connectorHealth: () => ({ count: 1, names: ["github"] }),
      branch: () => undefined,
    }),
  );
}

afterEach(() => {
  for (const d of disposables.splice(0)) d.dispose();
  vi.restoreAllMocks();
});

/** The generation and keys of the last render the webview was sent. */
async function lastRender(view: FakeView): Promise<{ generation: number; text: string }> {
  await vi.waitFor(() => {
    expect(view.posted.some((m) => (m as { type?: string }).type === "render")).toBe(true);
  });
  const render = view.posted.filter((m) => (m as { type?: string }).type === "render").at(-1) as {
    generation: number;
  };
  return { generation: render.generation, text: JSON.stringify(render) };
}

describe("the context view's row actions", () => {
  test("the webview gets slot keys, never the actions behind them", async () => {
    register();
    const view = resolveView();
    view.send({ type: "ready" });
    const { text } = await lastRender(view);
    expect(text).toContain('"actionKey":"connectors:0"');
    expect(text).not.toContain('"action"');
    expect(text).not.toContain('"kind":"command"');
  });

  test("an act runs the action the host attached to that slot", async () => {
    register();
    const run = vi.spyOn(vscode.commands, "executeCommand");
    const view = resolveView();
    view.send({ type: "ready" });
    const { generation } = await lastRender(view);
    view.send({ type: "act", generation, key: "connectors:0" });
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    expect((run.mock.calls[0] as unknown[] | undefined)?.[0]).toBe("nimbus.connectorsView.focus");
  });

  test("an act for an unknown slot or a stale generation runs nothing", async () => {
    register();
    const run = vi.spyOn(vscode.commands, "executeCommand");
    const view = resolveView();
    view.send({ type: "ready" });
    const { generation } = await lastRender(view);
    view.send({ type: "act", generation, key: "related:3" });
    view.send({ type: "act", generation: generation + 1, key: "connectors:0" });
    await new Promise((r) => setTimeout(r, 20));
    expect(run).not.toHaveBeenCalled();
  });

  test.each([
    ["the setting is turned off", (v: FakeView) => v],
    ["the view is hidden", (v: FakeView) => v],
    ["the view is disposed", (v: FakeView) => v],
  ])("nothing painted before acts once %s", async (name) => {
    register();
    const run = vi.spyOn(vscode.commands, "executeCommand");
    const view = resolveView();
    view.send({ type: "ready" });
    const { generation } = await lastRender(view);
    if (name === "the setting is turned off") {
      enabled = false;
      view.send({ type: "ready" });
      await vi.waitFor(() =>
        expect(view.posted.some((m) => (m as { type?: string }).type === "paused")).toBe(true),
      );
      enabled = true;
    } else if (name === "the view is hidden") {
      view.hide();
      view.visible = true;
    } else {
      view.dispose();
    }
    view.send({ type: "act", generation, key: "connectors:0" });
    await new Promise((r) => setTimeout(r, 20));
    expect(run).not.toHaveBeenCalled();
  });

  test("a file opens at its line, clamped to the document's last line", async () => {
    vscode.workspace.defaultLineCount = 3;
    const show = vi.spyOn(vscode.window, "showTextDocument");
    await openFileAt("/repo/a.ts", 10_000);
    const opts = show.mock.calls[0]?.[1] as { selection: { start: { line: number } } };
    expect(opts.selection.start.line).toBe(2);
    vscode.workspace.defaultLineCount = 0;
    await openFileAt("/repo/a.ts", 5);
    const empty = show.mock.calls[1]?.[1] as { selection: { start: { line: number } } };
    expect(empty.selection.start.line).toBe(0);
    vscode.workspace.defaultLineCount = 1;
  });
});
