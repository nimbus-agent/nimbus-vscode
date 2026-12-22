// The pre-flight gate: the surfaces that pass through it, and a send it blocks.

import { describe, expect, test, vi } from "vitest";
import { workspace as vscodeWorkspace } from "vscode";
import { activateWithDeps } from "../../../src/extension.js";
import { cmd, makeFixture, waitForConnect } from "./activation-fixture.js";
import { doneAskStream, replyStream } from "./fake-ask-stream.js";
import { type ClientLike, makeFakeClient } from "./fake-gateway-client.js";

describe("activateWithDeps", () => {
  test("nimbus.generateTests opens a fresh untitled document on each invocation", async () => {
    // Regression guard: deriveTestFileName is deterministic, so running
    // Generate Tests twice on the same source used to reuse the exact same
    // `untitled:` URI — VS Code identifies untitled documents by URI, so the
    // second call resolved to the SAME document and editor.edit() prepended
    // onto whatever was already there. Exercises the REAL createUntitledOpener
    // (deps.openUntitled is left uninjected by makeFixture), spying on the
    // vscode stub's workspace.openTextDocument the same way other tests spy on
    // `commands`/`env` to observe real glue.
    const f = makeFixture({
      activeEditor: {
        text: "export const x = 1;",
        empty: true,
        fileName: "a.ts",
        languageId: "typescript",
      },
      openClient: makeFakeClient({
        agentInvoke: async () => ({ reply: "```ts\nexpect(1).toBe(1);\n```" }),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const openTextDocument = vi.spyOn(vscodeWorkspace, "openTextDocument");
    await cmd(f, "nimbus.generateTests")();
    await cmd(f, "nimbus.generateTests")();
    const untitledUris = openTextDocument.mock.calls
      .map((c) => String(c[0]))
      .filter((u) => u.startsWith("untitled:"));
    expect(untitledUris).toHaveLength(2);
    expect(untitledUris[0]).not.toBe(untitledUris[1]);
    // The tab's displayed name (and hence its syntax highlighting) still comes
    // from the derived test filename, unaffected by the per-call qualifier.
    for (const uri of untitledUris) expect(uri.endsWith("/a.test.ts")).toBe(true);
    openTextDocument.mockRestore();
  });
});

describe("pre-flight commands", () => {
  test("registers both", () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    expect(f.commandHandlers.has("nimbus.showLastOutbound")).toBe(true);
    expect(f.commandHandlers.has("nimbus.resetPreflightPrompts")).toBe(true);
  });

  test("showLastOutbound says so plainly when nothing has been sent", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await cmd(f, "nimbus.showLastOutbound")();
    expect(f.infoMessages.join(" ")).toContain("nothing has been sent");
    expect(f.openedDocs).toEqual([]);
  });

  test("resetPreflightPrompts clears the skips and says so", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await cmd(f, "nimbus.resetPreflightPrompts")();
    expect(f.infoMessages.join(" ")).toContain("shown again");
  });
});

describe("pre-flight gate blocks a send", () => {
  const editor = {
    text: "const secret = 1;",
    empty: true,
    fileName: "/p/a.ts",
    languageId: "typescript",
  };

  test("quick ask sends nothing and reports no error when the modal is dismissed", async () => {
    let invoked = 0;
    const f = makeFixture({
      activeEditor: editor,
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["what is this?"],
      // Dismissed — the gate fails closed.
      warnMessageClicks: [undefined],
      openClient: makeFakeClient({
        askStream: replyStream("should never be produced", () => {
          invoked += 1;
        }),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(invoked).toBe(0);
    expect(f.openedDocs).toEqual([]);
    // Cancelling is a normal outcome, not a failure.
    expect(f.errorMessages).toEqual([]);
  });

  test("the modal names the file and its scope before anything leaves", async () => {
    const f = makeFixture({
      activeEditor: editor,
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["what is this?"],
      warnMessageClicks: [undefined],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    const detail = vi.mocked(f.deps.window.showWarningMessage).mock.calls.at(-1)?.[1] as
      | { detail?: string }
      | undefined;
    expect(detail?.detail).toContain("Quick Ask");
    // The path is redacted to a basename even in the local preview.
    expect(detail?.detail).toContain("a.ts — whole file");
    expect(detail?.detail).not.toContain("/p/a.ts");
  });

  test("showLastOutbound reveals what the last send actually carried", async () => {
    const f = makeFixture({
      activeEditor: editor,
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["what is this?"],
      openClient: makeFakeClient({
        askStream: replyStream("ok"),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    await cmd(f, "nimbus.showLastOutbound")();
    const doc = f.openedDocs.at(-1);
    expect(doc?.title).toBe("Nimbus outbound.md");
    expect(doc?.content).toContain("what is this?");
    expect(doc?.content).toContain("const secret = 1;");
  });
});

describe("pass-through surfaces route through the seam", () => {
  test("an Ask-panel send is recorded but never prompts", async () => {
    const f = makeFixture({
      inputBoxAnswers: ["why is p99 up?"],
      openClient: makeFakeClient({ askStream: doneAskStream() } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.ask")();
    // The user typed it, so nothing is asked — but it still routed through the
    // seam, which is what "no call site bypasses the gate" means.
    expect(f.warnMessages).toEqual([]);
    await cmd(f, "nimbus.showLastOutbound")();
    const doc = f.openedDocs.at(-1);
    expect(doc?.title).toBe("Nimbus outbound.md");
    expect(doc?.content).toContain("Ask panel");
    expect(doc?.content).toContain("why is p99 up?");
  });
});
