// Draft reply.

import { describe, expect, test, vi } from "vitest";
import { createReviewCommands, type ReviewCommandDeps } from "../../src/branch/review-commands.js";
import { harness, messages, ROOT, state, thread } from "./helpers/branch-review-harness.js";

describe("Draft reply", () => {
  const draftReply = "Thanks — 503 now retries too.";

  function drafting(over: Partial<ReviewCommandDeps> = {}, threads = [thread()]) {
    const invoke = vi.fn().mockResolvedValue({ reply: draftReply });
    return harness({ invoke: () => invoke, ...over }, threads);
  }

  test.each([
    ["an address", "dana@acme.com"],
    ["an address split by an invisible character", "dana@\u200Bacme.com"],
    ["a null name", null],
  ])("the buffer's file name never carries %s", async (_label, name) => {
    const { deps, cmds } = drafting({}, [thread({}, { authorName: name })]);
    await cmds.draftReply("c1");
    const arg = vi.mocked(deps.openUntitled).mock.calls[0]?.[0];
    expect(arg?.fileName).not.toMatch(/acme/i);
    expect(arg?.fileName).toBe("Reply to reviewer.md");
  });

  test("the preview text sent to the model never carries an address", async () => {
    const invoke = vi.fn().mockResolvedValue({ reply: draftReply });
    const { cmds } = harness({ invoke: () => invoke }, [
      thread({}, { authorName: "dana@\u200Bacme.com" }),
    ]);
    await cmds.draftReply("c1");
    for (const c of invoke.mock.calls) expect(JSON.stringify(c)).not.toMatch(/acme/i);
  });

  test("drafts into an untitled Markdown buffer, then offers Copy and open on GitHub", async () => {
    const { deps, cmds } = drafting();
    vi.mocked(deps.window.showInformationMessage).mockResolvedValue(
      "Copy and open on GitHub" as never,
    );
    await cmds.draftReply("c1");
    expect(deps.openUntitled).toHaveBeenCalledWith({
      fileName: "Reply to bob.md",
      content: draftReply,
    });
    expect(deps.window.showInformationMessage).toHaveBeenCalledWith(
      "Nimbus: reply drafted — post it yourself.",
      {},
      "Copy and open on GitHub",
    );
    expect(deps.copy).toHaveBeenCalledWith(draftReply);
    expect(deps.openExternal).toHaveBeenCalledWith("https://github.com/o/r/pull/7#discussion_r1");
  });

  test("Copy and open copies the buffer as edited, not the draft as generated", async () => {
    const { deps, cmds } = drafting({
      openUntitled: vi.fn().mockResolvedValue(() => "my edited reply"),
    });
    vi.mocked(deps.window.showInformationMessage).mockResolvedValue(
      "Copy and open on GitHub" as never,
    );
    await cmds.draftReply("c1");
    expect(deps.copy).toHaveBeenCalledWith("my edited reply");
  });

  test("the gate sees the PR title, the thread and the code excerpt", async () => {
    const { cmds, deps } = drafting();
    await cmds.draftReply("c1");
    const invoke = deps.invoke() as ReturnType<typeof vi.fn>;
    const [prompt, , meta, title] = invoke.mock.calls[0] ?? [];
    expect(prompt).toContain("Fix login retries");
    expect(prompt).toContain("please handle 503 too");
    expect(prompt).toContain("Context: lines 10-50 of src/a.ts");
    expect(meta.action).toBe("Draft Reply");
    expect(title).toBe("Nimbus: drafting a reply…");
  });

  test("without a safe link the button is not offered", async () => {
    const { deps, cmds } = drafting();
    const noLinks = state([thread({}, { url: "javascript:alert(1)" })]);
    if (noLinks.kind === "ready" && noLinks.pr !== undefined) {
      noLinks.pr = { ...noLinks.pr, url: null };
    }
    const cmds2 = createReviewCommands({ ...deps, state: () => noLinks });
    await cmds2.draftReply("c1");
    expect(deps.window.showInformationMessage).toHaveBeenCalledWith(
      "Nimbus: reply drafted — post it yourself.",
      {},
    );
    void cmds;
  });

  test("a conversation comment sends no code and reads no file", async () => {
    const { deps, cmds } = drafting({}, [thread({ path: null, line: null })]);
    await cmds.draftReply("c1");
    expect(deps.textOf).not.toHaveBeenCalled();
    const invoke = deps.invoke() as ReturnType<typeof vi.fn>;
    expect(invoke.mock.calls[0]?.[0]).not.toContain("Context:");
    expect(invoke.mock.calls[0]?.[2].files).toEqual([]);
  });

  test("a path outside the repository is never read or named", async () => {
    const { deps, cmds } = drafting({}, [thread({ path: "../../etc/passwd", line: 1 })]);
    await cmds.draftReply("c1");
    expect(deps.textOf).not.toHaveBeenCalled();
    const invoke = deps.invoke() as ReturnType<typeof vi.fn>;
    expect(invoke.mock.calls[0]?.[0]).not.toContain("passwd");
    expect(invoke.mock.calls[0]?.[2].files).toEqual([]);
  });

  test("a secret file sends its path only", async () => {
    const { deps, cmds } = drafting({}, [thread({ path: ".env" })]);
    await cmds.draftReply("c1");
    expect(deps.textOf).not.toHaveBeenCalled();
    const invoke = deps.invoke() as ReturnType<typeof vi.fn>;
    expect(invoke.mock.calls[0]?.[2].files).toEqual([
      { name: ".env", note: "possible secret · code not sent" },
    ]);
  });

  test("a symlink out of the repository sends the path only, and reads nothing", async () => {
    const realpath = vi.fn(async (p: string) => (p === ROOT ? ROOT : "/etc/shadow"));
    const { deps, cmds } = drafting({ realpath });
    await cmds.draftReply("c1");
    expect(deps.textOf).not.toHaveBeenCalled();
    const invoke = deps.invoke() as ReturnType<typeof vi.fn>;
    expect(invoke.mock.calls[0]?.[2].files).toEqual([{ name: "src/a.ts", note: "path only" }]);
  });

  test("a path resolving to a secret file sends its path only", async () => {
    const realpath = vi.fn(async (p: string) => (p === ROOT ? ROOT : `${ROOT}/config/.env`));
    const { deps, cmds } = drafting({ realpath });
    await cmds.draftReply("c1");
    expect(deps.textOf).not.toHaveBeenCalled();
    const invoke = deps.invoke() as ReturnType<typeof vi.fn>;
    expect(invoke.mock.calls[0]?.[2].files).toEqual([
      { name: "src/a.ts", note: "possible secret · code not sent" },
    ]);
  });

  test("a browser that fails to open is reported; the clipboard still holds the reply", async () => {
    const { deps, cmds } = drafting({ openExternal: vi.fn().mockResolvedValue(false) });
    vi.mocked(deps.window.showInformationMessage).mockResolvedValue(
      "Copy and open on GitHub" as never,
    );
    await cmds.draftReply("c1");
    expect(deps.copy).toHaveBeenCalled();
    expect(messages(deps)).toContain(
      "Nimbus: the reply is on the clipboard, but GitHub could not be opened.",
    );
  });

  test("a binary file sends its path only", async () => {
    const { deps, cmds } = drafting({ textOf: vi.fn().mockResolvedValue("a\0b") });
    await cmds.draftReply("c1");
    const invoke = deps.invoke() as ReturnType<typeof vi.fn>;
    expect(invoke.mock.calls[0]?.[0]).not.toContain("Context:");
    expect(invoke.mock.calls[0]?.[2].files).toEqual([
      { name: "src/a.ts", note: "binary · code not sent" },
    ]);
  });

  test("an unreadable file degrades to the path, not a refusal", async () => {
    const { deps, cmds } = drafting({ textOf: vi.fn().mockResolvedValue(undefined) });
    await cmds.draftReply("c1");
    const invoke = deps.invoke() as ReturnType<typeof vi.fn>;
    expect(invoke).toHaveBeenCalled();
    expect(invoke.mock.calls[0]?.[2].files).toEqual([{ name: "src/a.ts", note: "path only" }]);
  });

  test("an odd author name cannot shape the buffer's file name", async () => {
    const { deps, cmds } = drafting({}, [thread({}, { authorName: "../x y[bot]" })]);
    await cmds.draftReply("c1");
    expect(vi.mocked(deps.openUntitled).mock.calls[0]?.[0].fileName).toBe("Reply to ..xybot.md");
    const { deps: d2, cmds: c2 } = drafting({}, [thread({}, { authorName: null })]);
    await c2.draftReply("c1");
    expect(vi.mocked(d2.openUntitled).mock.calls[0]?.[0].fileName).toBe("Reply to reviewer.md");
  });
});
