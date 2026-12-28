import { describe, expect, test, vi } from "vitest";
import { createModalSurface } from "../../src/hitl/hitl-modal.js";
import { createToastSurface } from "../../src/hitl/hitl-toast.js";
import type { CancellationTokenLike, ProgressLike, WindowApi } from "../../src/vscode-shim.js";

function fakeWindow(answer: string | undefined): WindowApi {
  const showInformationMessage = vi.fn(async () => answer);
  return {
    createOutputChannel: () => ({
      appendLine: () => undefined,
      show: () => undefined,
      dispose: () => undefined,
    }),
    createStatusBarItem: () => ({
      text: "",
      tooltip: undefined,
      command: undefined,
      backgroundColor: undefined,
      show: () => undefined,
      hide: () => undefined,
      dispose: () => undefined,
    }),
    showInformationMessage: showInformationMessage,
    showErrorMessage: vi.fn(async () => answer),
    showWarningMessage: vi.fn(),
    showInputBox: vi.fn(),
    showQuickPick: vi.fn(),
    createQuickPick: vi.fn(),
    registerTreeDataProvider: vi.fn(() => ({ dispose: () => undefined })),
    createTreeView: vi.fn(() => ({
      reveal: async () => undefined,
      visible: false,
      onDidChangeVisibility: () => ({ dispose: () => undefined }),
      dispose: () => undefined,
    })),
    onDidChangeActiveTextEditor: vi.fn(() => ({ dispose: () => undefined })),
    activeTextEditor: undefined,
    // As real VS Code calls it: `task(progress, token)`, progress first.
    withProgress: (async (
      _opts: unknown,
      task: (progress: ProgressLike, token: CancellationTokenLike) => Promise<unknown>,
    ) =>
      task(
        { report: () => undefined },
        // A token that never fires: nothing in these tests cancels a send.
        { onCancellationRequested: () => ({ dispose: () => undefined }) },
      )) as WindowApi["withProgress"],
  };
}

describe("ToastSurface", () => {
  test("returns approve when user clicks Approve", async () => {
    const surf = createToastSurface(fakeWindow("Approve"));
    const r = await surf({ requestId: "r1", prompt: "ok?" });
    expect(r).toBe("approve");
  });
  test("returns reject when user clicks Reject", async () => {
    const surf = createToastSurface(fakeWindow("Reject"));
    const r = await surf({ requestId: "r1", prompt: "ok?" });
    expect(r).toBe("reject");
  });
  test("returns undefined when dismissed", async () => {
    const surf = createToastSurface(fakeWindow(undefined));
    const r = await surf({ requestId: "r1", prompt: "ok?" });
    expect(r).toBeUndefined();
  });
  test("View Details asks for the details, and decides nothing", async () => {
    const surf = createToastSurface(fakeWindow("View Details"));
    expect(await surf({ requestId: "r1", prompt: "ok?" })).toBe("details");
  });
  test("is an error-level notification: VS Code hides every other kind after seconds", async () => {
    const window = fakeWindow("Approve");
    await createToastSurface(window)({
      requestId: "r1",
      prompt: "Write the note?\n  Before: empty\n[x](command:evil)",
    });
    expect(window.showInformationMessage).not.toHaveBeenCalled();
    // On one line, readable, and with no link the Gateway's text could smuggle in.
    expect(vi.mocked(window.showErrorMessage).mock.calls[0]?.[0]).toBe(
      "Nimbus needs your approval: Write the note? · Before: empty · [x] (command:evil)",
    );
  });

  const shownFor = async (prompt: string): Promise<unknown> => {
    const window = fakeWindow(undefined);
    await createToastSurface(window)({ requestId: "r1", prompt });
    return vi.mocked(window.showErrorMessage).mock.calls[0]?.[0];
  };
  const LEAD = "Nimbus needs your approval: ";

  test("only space holding a line break becomes a mark, one for the whole run", async () => {
    for (const [prompt, text] of [
      ["", ""],
      [" \n \n ", ""],
      ["a\nb", "a · b"],
      ["a \t\r\n\n\u00a0 \n  b", "a · b"],
      ["a\n\nb\nc", "a · b · c"],
      ["a    b", "a    b"],
      // A carriage return or a line separator alone is no line break: it is shown as itself.
      ["a \r b", "a \\u{d} b"],
      ["a\u2028b", "a\\u{2028}b"],
    ] as const) {
      expect(await shownFor(prompt)).toBe(LEAD + text);
    }
  });

  test("a very long run of space, with a break or without, does not stall", async () => {
    const gap = " ".repeat(100_000);
    expect(await shownFor(`a${gap}b`)).toBe(`${LEAD}a${gap}b`);
    expect(await shownFor(`a${gap}\n${gap}b`)).toBe(`${LEAD}a · b`);
  });
});

describe("ModalSurface", () => {
  test("uses {modal:true} option", async () => {
    const calls: { args: unknown[] }[] = [];
    const window: WindowApi = {
      ...fakeWindow("Approve"),
      showInformationMessage: async (...args: unknown[]) => {
        calls.push({ args });
        return "Approve";
      },
    };
    const surf = createModalSurface(window);
    await surf({ requestId: "r1", prompt: "ok?\nBefore: empty" });
    // The whole question, with its line breaks.
    expect(calls[0]?.args[1]).toEqual({ modal: true, detail: "ok?\nBefore: empty" });
  });

  test("shows a character that hides or reorders text as an escape", async () => {
    let detail: unknown;
    const surf = createModalSurface({
      ...fakeWindow("Approve"),
      showInformationMessage: async (...args: unknown[]) => {
        detail = (args[1] as { detail: string }).detail;
        return "Approve";
      },
    });
    await surf({ requestId: "r1", prompt: "Send to\u202E moc.live?\nNow" });
    expect(detail).toBe(String.raw`Send to\u202e moc.live?${"\n"}Now`);
  });

  test("returns approve when user clicks Approve", async () => {
    const surf = createModalSurface(fakeWindow("Approve"));
    expect(await surf({ requestId: "r1", prompt: "ok?" })).toBe("approve");
  });

  test("returns reject when user clicks Reject", async () => {
    const surf = createModalSurface(fakeWindow("Reject"));
    expect(await surf({ requestId: "r1", prompt: "ok?" })).toBe("reject");
  });

  test("View Details asks for the details", async () => {
    const surf = createModalSurface(fakeWindow("View Details"));
    expect(await surf({ requestId: "r1", prompt: "ok?" })).toBe("details");
  });

  test("returns undefined when the modal is dismissed", async () => {
    const surf = createModalSurface(fakeWindow(undefined));
    expect(await surf({ requestId: "r1", prompt: "ok?" })).toBeUndefined();
  });
});
