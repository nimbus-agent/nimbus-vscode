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
    showErrorMessage: vi.fn(),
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
  test("returns undefined when the user clicks View Details", async () => {
    const surf = createToastSurface(fakeWindow("View Details"));
    const r = await surf({ requestId: "r1", prompt: "ok?" });
    expect(r).toBeUndefined();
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
    await surf({ requestId: "r1", prompt: "ok?" });
    expect(calls[0]?.args[1]).toEqual({ modal: true });
  });

  test("returns approve when user clicks Approve", async () => {
    const surf = createModalSurface(fakeWindow("Approve"));
    expect(await surf({ requestId: "r1", prompt: "ok?" })).toBe("approve");
  });

  test("returns reject when user clicks Reject", async () => {
    const surf = createModalSurface(fakeWindow("Reject"));
    expect(await surf({ requestId: "r1", prompt: "ok?" })).toBe("reject");
  });

  test("returns undefined when the modal is dismissed", async () => {
    const surf = createModalSurface(fakeWindow(undefined));
    expect(await surf({ requestId: "r1", prompt: "ok?" })).toBeUndefined();
  });
});
