// Quick Ask: what it sends, what it opens, and its question box.

import { describe, expect, test, type vi } from "vitest";
import { activateWithDeps } from "../../../src/extension.js";
import { cmd, flush, makeFixture, waitForConnect } from "./activation-fixture.js";
import { eventStream, replyStream } from "./fake-ask-stream.js";
import { type ClientLike, disconnectedClient, makeFakeClient } from "./fake-gateway-client.js";

describe("activateWithDeps", () => {
  test("quick ask sends the selection and shows the reply", async () => {
    const calls: Array<{ input: string; options?: unknown }> = [];
    const f = makeFixture({
      activeEditor: {
        // The selection is cut from the text by line, so the text holds it.
        text: "const x = 1\nother",
        selectionText: "const x = 1",
        fileName: "/p/a.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["what is this?"],
      openClient: makeFakeClient({
        askStream: replyStream("It declares x.", (input, options) =>
          calls.push({ input, options }),
        ),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toContain("what is this?");
    expect(calls[0]?.input).toContain("const x = 1");
    expect(f.openedDocs.at(-1)).toEqual({ title: "Nimbus reply.md", content: "It declares x." });
  });

  test("quick ask with no selection sends the whole file", async () => {
    const calls: Array<{ input: string }> = [];
    const f = makeFixture({
      activeEditor: {
        text: "line1\nline2",
        empty: true,
        fileName: "/p/b.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["summarize"],
      openClient: makeFakeClient({
        askStream: replyStream("ok", (input) => calls.push({ input })),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(calls[0]?.input).toContain("line1\nline2");
  });

  test("quick ask falls back to the whole file when the selection is whitespace-only", async () => {
    const calls: Array<{ input: string }> = [];
    const f = makeFixture({
      // selection is non-empty (empty: false) but whitespace-only → fall back to whole file
      activeEditor: {
        text: "whole file body",
        selectionText: "   \n  ",
        fileName: "/p/e.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["explain"],
      openClient: makeFakeClient({
        askStream: replyStream("ok", (input) => calls.push({ input })),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(calls[0]?.input).toContain("whole file body");
  });

  test("quick ask shows an error and opens no doc when disconnected", async () => {
    const f = makeFixture({
      activeEditor: { text: "x", fileName: "/p/c.ts", languageId: "typescript" },
      inputBoxAnswers: ["q"],
      openClient: disconnectedClient(),
    });
    activateWithDeps(f.ctx, f.deps);
    await flush();
    await cmd(f, "nimbus.quickAsk")();
    expect(f.errorMessages).toContain("Nimbus: not connected to the Gateway.");
    expect(f.openedDocs).toHaveLength(0);
  });

  test("quick ask reports when the agent returns no reply", async () => {
    const f = makeFixture({
      activeEditor: {
        text: "x",
        selectionText: "x",
        fileName: "/p/d.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["q"],
      openClient: makeFakeClient({
        askStream: replyStream("   "),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(f.infoMessages.some((m) => m.includes("no reply"))).toBe(true);
    expect(f.openedDocs).toHaveLength(0);
  });

  test("quick ask forwards the configured agent and a cancel signal", async () => {
    const calls: Array<{ options?: unknown }> = [];
    const f = makeFixture({
      cfg: { askAgent: "myagent" },
      activeEditor: {
        text: "x",
        selectionText: "const x = 1",
        fileName: "/p/a.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["q"],
      openClient: makeFakeClient({
        askStream: replyStream("ok", (_input, options) => calls.push({ options })),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(calls[0]?.options).toEqual({ agent: "myagent", signal: expect.any(AbortSignal) });
  });

  test("quick ask omits the agent when askAgent is unset", async () => {
    const calls: Array<{ options?: unknown }> = [];
    const f = makeFixture({
      activeEditor: {
        text: "x",
        selectionText: "const x = 1",
        fileName: "/p/a.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["q"],
      openClient: makeFakeClient({
        askStream: replyStream("ok", (_input, options) => calls.push({ options })),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(calls[0]?.options).toEqual({ signal: expect.any(AbortSignal) });
  });

  test("quick ask surfaces an error event and opens no doc", async () => {
    const f = makeFixture({
      activeEditor: {
        text: "x",
        selectionText: "const x = 1",
        fileName: "/p/a.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["q"],
      openClient: makeFakeClient({
        askStream: eventStream([{ type: "error", code: "stream_error", message: "boom" }]),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(f.warnMessages).toContain("Nimbus: couldn't answer: boom.");
    expect(f.openedDocs).toHaveLength(0);
  });

  test("quick ask seeds the input box with the chosen preset prompt", async () => {
    const inputs: string[] = [];
    const f = makeFixture({
      activeEditor: {
        text: "x",
        selectionText: "const x = 1",
        fileName: "/p/a.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [
        {
          label: "Explain",
          preset: { label: "Explain", prompt: "Explain what this code does, step by step." },
        },
      ],
      inputBoxAnswers: ["Explain what this code does, step by step."],
      openClient: makeFakeClient({
        askStream: replyStream("done", (input) => inputs.push(input)),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    const inputBox = f.deps.window.showInputBox as unknown as ReturnType<typeof vi.fn>;
    const opts = inputBox.mock.calls[0]?.[0] as { value?: string } | undefined;
    expect(opts?.value).toBe("Explain what this code does, step by step.");
    expect(inputs[0]).toContain("Explain what this code does, step by step.");
  });

  test("quick ask does nothing when the picker is cancelled", async () => {
    const inputs: string[] = [];
    const f = makeFixture({
      activeEditor: {
        text: "x",
        selectionText: "const x = 1",
        fileName: "/p/a.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [undefined],
      inputBoxAnswers: ["should not be used"],
      openClient: makeFakeClient({
        askStream: replyStream("x", (input) => inputs.push(input)),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(inputs).toHaveLength(0);
    expect(f.openedDocs).toHaveLength(0);
    const inputBox = f.deps.window.showInputBox as unknown as ReturnType<typeof vi.fn>;
    expect(inputBox).not.toHaveBeenCalled();
  });

  test("quick ask errors when there is no active editor", async () => {
    let invoked = 0;
    const f = makeFixture({
      inputBoxAnswers: ["q"],
      openClient: makeFakeClient({
        askStream: replyStream("ok", () => {
          invoked += 1;
        }),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(f.errorMessages.some((m) => m.includes("open a file first"))).toBe(true);
    expect(invoked).toBe(0);
    expect(f.openedDocs).toHaveLength(0);
  });

  test("quick ask builds picker items from configured presets plus the custom row", async () => {
    const configuredPreset = {
      label: "Explain",
      prompt: "Explain this.",
      description: "step-by-step",
    };
    const f = makeFixture({
      cfg: { "quickAsk.presets": [configuredPreset] },
      activeEditor: {
        text: "x",
        selectionText: "const x = 1",
        fileName: "/p/a.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["q"],
      openClient: makeFakeClient({
        askStream: replyStream("ok"),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    const showQuickPick = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
    const items = showQuickPick.mock.calls[0]?.[0] as Array<{
      label: string;
      detail?: string;
      preset?: unknown;
    }>;
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      label: "Explain",
      detail: "step-by-step",
      preset: configuredPreset,
    });
    expect(items.at(-1)).toEqual({ label: "Custom question…" });
    expect(items.at(-1)?.preset).toBeUndefined();
  });

  test("quick ask warns when the file content is truncated to the context cap", async () => {
    const bigText = "x".repeat(60_000); // exceeds QUICK_ASK_MAX_CONTEXT_CHARS (50_000)
    const calls: Array<{ input: string }> = [];
    const f = makeFixture({
      activeEditor: { text: bigText, empty: true, fileName: "/p/big.ts", languageId: "typescript" },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["q"],
      openClient: makeFakeClient({
        askStream: replyStream("ok", (input) => calls.push({ input })),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(f.warnMessages.some((m) => m.includes("context truncated"))).toBe(true);
    expect(calls[0]?.input).toContain("(truncated)");
  });
});

describe("quick ask — the question box", () => {
  test.each([
    ["dismissed", undefined],
    ["answered with only whitespace", "   "],
  ])("a question box %s sends nothing and says nothing", async (_label, answer) => {
    const askStream = replyStream("x");
    const f = makeFixture({
      activeEditor: { text: "const a = 1;", empty: true, fileName: "a.ts" },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: [answer],
      openClient: makeFakeClient({ askStream } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(f.deps.window.showInputBox).toHaveBeenCalledTimes(1);
    expect(askStream).not.toHaveBeenCalled();
    expect(f.errorMessages).toEqual([]);
    expect(f.openedDocs).toEqual([]);
  });
});
