import type { ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import {
  canSuggestFix,
  createReviewCommands,
  type ReviewCommandDeps,
} from "../../src/branch/review-commands.js";
import type { BranchState } from "../../src/branch/state.js";
import type { ReviewThread } from "../../src/branch/threads.js";
import { EgressCancelled } from "../../src/egress/gated-client.js";

const ROOT = "/repo";

function entry(over: Partial<ReviewEntry>): ReviewEntry {
  return {
    id: "c1",
    authorId: null,
    authorName: "bob",
    state: null,
    kind: "inline",
    body: "please handle 503 too",
    modifiedAt: 1,
    url: "https://github.com/o/r/pull/7#discussion_r1",
    path: "src/a.ts",
    line: 30,
    inReplyTo: null,
    ...over,
  };
}

function thread(over: Partial<ReviewThread> = {}, root: Partial<ReviewEntry> = {}): ReviewThread {
  return {
    key: "c1",
    root: entry(root),
    replies: [],
    path: "src/a.ts",
    line: 30,
    lastActivityAt: 1,
    ...over,
  };
}

function state(threads: ReviewThread[]): BranchState {
  return {
    kind: "ready",
    repoRoot: ROOT,
    branch: "feat/x",
    forge: { service: "github", repo: "o/r", host: "github.com" },
    pr: {
      id: "github:o/r#7",
      service: "github",
      type: "pr",
      title: "Fix login retries",
      url: "https://github.com/o/r/pull/7",
      modified_at: 1,
    },
    prDraft: undefined,
    run: undefined,
    reviews: { reviews: [], reviewsTruncated: false, threads, truncated: false },
    error: undefined,
    checkedAt: 1,
  };
}

const FILE = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n");
const FIX_REPLY = `\`\`\`ts\n${Array.from({ length: 11 }, (_, i) => `fixed ${i + 25}`).join("\n")}\n\`\`\``;

function harness(over: Partial<ReviewCommandDeps> = {}, threads = [thread()]) {
  const invoke = vi.fn().mockResolvedValue({ reply: FIX_REPLY });
  const deps: ReviewCommandDeps = {
    state: () => state(threads),
    invoke: () => invoke,
    agent: () => "",
    textOf: vi.fn().mockResolvedValue(FILE),
    looksBinary: vi.fn().mockResolvedValue(false),
    realpath: vi.fn(async (p: string) => p),
    fileChanged: () => false,
    fileDirty: () => false,
    openDiff: vi.fn().mockResolvedValue(undefined),
    openUntitled: vi.fn().mockResolvedValue(undefined),
    copy: vi.fn().mockResolvedValue(undefined),
    openExternal: vi.fn().mockResolvedValue(true),
    window: {
      showErrorMessage: vi.fn(),
      showInformationMessage: vi.fn().mockResolvedValue(undefined),
      showWarningMessage: vi.fn(),
    } as unknown as ReviewCommandDeps["window"],
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ...over,
  };
  return { deps, invoke, cmds: createReviewCommands(deps) };
}

const messages = (deps: ReviewCommandDeps): string[] =>
  [
    deps.window.showInformationMessage,
    deps.window.showWarningMessage,
    deps.window.showErrorMessage,
  ].flatMap((f) => vi.mocked(f).mock.calls.map((c) => String(c[0])));

describe("canSuggestFix", () => {
  test("only a thread on a line of a path inside the repository", () => {
    expect(canSuggestFix(ROOT, thread())).toBe(true);
    expect(canSuggestFix(ROOT, thread({ line: null }))).toBe(false);
    expect(canSuggestFix(ROOT, thread({ path: null, line: null }))).toBe(false);
    expect(canSuggestFix(ROOT, thread({ path: "../../etc/passwd" }))).toBe(false);
    expect(canSuggestFix(ROOT, thread({ path: ".env" }))).toBe(false);
  });
});

describe("both commands", () => {
  test("a key that a refresh removed says so and sends nothing", async () => {
    for (const run of ["suggestFix", "draftReply"] as const) {
      const { deps, invoke, cmds } = harness();
      await cmds[run]("gone");
      expect(invoke).not.toHaveBeenCalled();
      expect(messages(deps)).toContain("Nimbus: that review thread is no longer on this branch.");
    }
  });

  test("disconnected, they say so before reading any file", async () => {
    for (const run of ["suggestFix", "draftReply"] as const) {
      const { deps, cmds } = harness({ invoke: () => undefined });
      await cmds[run]("c1");
      expect(deps.textOf).not.toHaveBeenCalled();
      expect(messages(deps)).toContain("Nimbus: not connected to Gateway.");
    }
  });

  test("a pre-flight cancel is silent", async () => {
    const invoke = vi.fn().mockRejectedValue(new EgressCancelled());
    const { deps, cmds } = harness({ invoke: () => invoke });
    await cmds.draftReply("c1");
    await cmds.suggestFix("c1");
    expect(deps.window.showErrorMessage).not.toHaveBeenCalled();
  });

  test("any other failure is reported", async () => {
    const invoke = vi.fn().mockRejectedValue(new Error("boom"));
    const { deps, cmds } = harness({ invoke: () => invoke });
    await cmds.draftReply("c1");
    expect(messages(deps).some((m) => m.includes("boom"))).toBe(true);
  });
});

describe("Suggest a fix", () => {
  test("sends the fix prompt through the gate and diffs the spliced reply against the file", async () => {
    const { deps, invoke, cmds } = harness();
    await cmds.suggestFix("c1");
    const [prompt, opts, meta, title] = invoke.mock.calls[0] ?? [];
    expect(prompt).toContain("Lines 25-35 of src/a.ts — the lines to replace:");
    expect(opts).toEqual({ stream: false });
    expect(meta.action).toBe("Suggest a Fix");
    expect(title).toBe("Nimbus: suggesting a fix…");
    const diff = vi.mocked(deps.openDiff).mock.calls[0]?.[0];
    expect(diff?.left).toBe(FILE);
    expect(diff?.title).toBe("src/a.ts ↔ Nimbus fix");
    const right = diff?.right.split("\n") ?? [];
    expect(right).toHaveLength(100);
    expect(right[23]).toBe("line 24");
    expect(right[24]).toBe("fixed 25");
    expect(right[34]).toBe("fixed 35");
    expect(right[35]).toBe("line 36");
  });

  test("a CRLF file keeps CRLF on every replaced line", async () => {
    const crlf = FILE.replaceAll("\n", "\r\n");
    const { deps, cmds } = harness({ textOf: vi.fn().mockResolvedValue(crlf) });
    await cmds.suggestFix("c1");
    const right = vi.mocked(deps.openDiff).mock.calls[0]?.[0].right ?? "";
    expect(right.replaceAll("\r\n", "")).not.toContain("\n");
    expect(right.split("\r\n")).toHaveLength(100);
  });

  test("a kept line that also appears outside the region is still spliced, never diffed whole", async () => {
    const same = Array.from({ length: 100 }, () => "return await fetch(url);").join("\n");
    const reply = `\`\`\`\n${Array.from({ length: 11 }, () => "return await fetch(url);").join("\n")}\nconst added = true;\n\`\`\``;
    const invoke = vi.fn().mockResolvedValue({ reply });
    const { deps, cmds } = harness({
      invoke: () => invoke,
      textOf: vi.fn().mockResolvedValue(same),
    });
    await cmds.suggestFix("c1");
    const right = vi.mocked(deps.openDiff).mock.calls[0]?.[0].right ?? "";
    expect(right.split("\n")).toHaveLength(101);
    expect(right.split("\n")[35]).toBe("const added = true;");
  });

  test("a reply with no code block opens no diff and says why", async () => {
    const invoke = vi.fn().mockResolvedValue({ reply: "No change is needed here." });
    const { deps, cmds } = harness({ invoke: () => invoke });
    await cmds.suggestFix("c1");
    expect(deps.openDiff).not.toHaveBeenCalled();
    expect(messages(deps)).toContain(
      "Nimbus: the reply did not contain a code block, so no diff was opened.",
    );
  });

  test("a fence inside the replacement does not cut it short", async () => {
    const body = Array.from({ length: 10 }, (_, i) => `fixed ${i + 25}`).join("\n");
    const reply = `\`\`\`\`ts\n${body}\nconst fence = "\`\`\`";\n\`\`\`\``;
    const invoke = vi.fn().mockResolvedValue({ reply });
    const { deps, cmds } = harness({ invoke: () => invoke });
    await cmds.suggestFix("c1");
    const right = vi.mocked(deps.openDiff).mock.calls[0]?.[0].right.split("\n") ?? [];
    expect(right[34]).toBe('const fence = "```";');
    expect(right[35]).toBe("line 36");
  });

  test("a path that resolves outside the repository (a symlink) is never read", async () => {
    const realpath = vi.fn(async (p: string) => (p === ROOT ? ROOT : "/home/me/.ssh/id_rsa"));
    const { deps, invoke, cmds } = harness({ realpath });
    await cmds.suggestFix("c1");
    expect(deps.textOf).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(messages(deps)).toContain(
      "Nimbus: src/a.ts resolves outside the repository, so no fix was requested.",
    );
  });

  test("a path that resolves to a secret file inside the repository is never read", async () => {
    const realpath = vi.fn(async (p: string) => (p === ROOT ? ROOT : `${ROOT}/.env`));
    const { deps, invoke, cmds } = harness({ realpath });
    await cmds.suggestFix("c1");
    expect(deps.textOf).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(messages(deps)[0]).toContain("possible secret · code not sent");
  });

  test("the file changing while the fix was generated refuses the diff", async () => {
    const textOf = vi.fn().mockResolvedValueOnce(FILE).mockResolvedValueOnce(`${FILE}\nmore`);
    const { deps, cmds } = harness({ textOf });
    await cmds.suggestFix("c1");
    expect(deps.openDiff).not.toHaveBeenCalled();
    expect(messages(deps)).toContain(
      "Nimbus: src/a.ts changed while the fix was being generated, so the diff would be misleading. Re-run the action.",
    );
  });

  test("a file that cannot be re-read refuses the diff", async () => {
    const textOf = vi.fn().mockResolvedValueOnce(FILE).mockResolvedValueOnce(undefined);
    const { deps, cmds } = harness({ textOf });
    await cmds.suggestFix("c1");
    expect(deps.openDiff).not.toHaveBeenCalled();
    expect(messages(deps)).toContain(
      "Nimbus: src/a.ts could not be re-read, so the fix could not be checked against the current file. Re-run the action.",
    );
  });

  test("an unreadable file sends nothing", async () => {
    const { deps, invoke, cmds } = harness({ textOf: vi.fn().mockResolvedValue(undefined) });
    await cmds.suggestFix("c1");
    expect(invoke).not.toHaveBeenCalled();
    expect(messages(deps)).toContain(
      "Nimbus: src/a.ts could not be read, so no fix was requested.",
    );
  });

  test("no code anchor refuses without reading", async () => {
    for (const t of [
      thread({ line: null }),
      thread({ path: null, line: null }),
      thread({ path: "../../etc/passwd" }),
    ]) {
      const { deps, invoke, cmds } = harness({}, [t]);
      await cmds.suggestFix("c1");
      expect(deps.textOf).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
      expect(messages(deps)[0]).toMatch(/not on a line of code/);
    }
  });

  test("a secret file is never read", async () => {
    const { deps, invoke, cmds } = harness({}, [thread({ path: ".env" })]);
    await cmds.suggestFix("c1");
    expect(deps.textOf).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(messages(deps)[0]).toContain("possible secret · code not sent");
  });

  test("a binary file sends nothing", async () => {
    const { deps, invoke, cmds } = harness({ textOf: vi.fn().mockResolvedValue("a\0b") });
    await cmds.suggestFix("c1");
    expect(invoke).not.toHaveBeenCalled();
    expect(messages(deps)[0]).toMatch(/binary/);
  });

  test("context too long to send whole sends nothing", async () => {
    const long = Array.from({ length: 100 }, () => "x".repeat(3000)).join("\n");
    const { deps, invoke, cmds } = harness({ textOf: vi.fn().mockResolvedValue(long) });
    await cmds.suggestFix("c1");
    expect(invoke).not.toHaveBeenCalled();
    expect(messages(deps)[0]).toMatch(/too long/);
  });

  test("drift adds the moved-code note", async () => {
    const { invoke, cmds } = harness({ fileChanged: () => true });
    await cmds.suggestFix("c1");
    expect(invoke.mock.calls[0]?.[0]).toContain("may have moved");
  });

  const MOVED =
    "The line number is from the pull request's version of the file; the code may have moved.";

  test.each(["suggestFix", "draftReply"] as const)(
    "%s: an unsaved edit adds the moved-code note",
    async (action) => {
      const send = vi.fn().mockResolvedValue({ reply: action === "draftReply" ? "ok" : FIX_REPLY });
      const h = harness({ fileChanged: () => false, fileDirty: () => true, invoke: () => send });
      await h.cmds[action]("c1");
      expect(send.mock.calls[0]?.[0]).toContain(MOVED);
    },
  );

  test.each(["suggestFix", "draftReply"] as const)(
    "%s: a clean, unchanged file carries no note",
    async (action) => {
      const send = vi.fn().mockResolvedValue({ reply: action === "draftReply" ? "ok" : FIX_REPLY });
      const h = harness({ invoke: () => send });
      await h.cmds[action]("c1");
      expect(send.mock.calls[0]?.[0]).not.toContain(MOVED);
    },
  );

  test("Draft reply: an edit made while the code was being read still adds the note", async () => {
    let edited = false;
    const send = vi.fn().mockResolvedValue({ reply: "ok" });
    const h = harness({
      fileDirty: () => edited,
      textOf: vi.fn(async () => {
        edited = true;
        return FILE;
      }),
      invoke: () => send,
    });
    await h.cmds.draftReply("c1");
    expect(send.mock.calls[0]?.[0]).toContain(MOVED);
  });

  test("Draft reply on a conversation thread never asks fileDirty", async () => {
    const fileDirty = vi.fn(() => true);
    const send = vi.fn().mockResolvedValue({ reply: "ok" });
    const h = harness({ fileDirty, invoke: () => send }, [thread({ path: null, line: null })]);
    await h.cmds.draftReply("c1");
    expect(fileDirty).not.toHaveBeenCalled();
    expect(send.mock.calls[0]?.[0]).not.toContain(MOVED);
  });
});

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

describe("a file VS Code will not open as text", () => {
  const unopenable = { textOf: vi.fn().mockResolvedValue(undefined) };

  test("Suggest a fix refuses a binary one as binary, and sends nothing", async () => {
    const { deps, invoke, cmds } = harness({
      ...unopenable,
      looksBinary: vi.fn().mockResolvedValue(true),
    });
    await cmds.suggestFix("c1");
    expect(invoke).not.toHaveBeenCalled();
    expect(messages(deps)).toEqual(["Nimbus: src/a.ts looks binary, so no fix was requested."]);
  });

  test("Suggest a fix still says could not be read for one that is not binary", async () => {
    const { deps, invoke, cmds } = harness(unopenable);
    await cmds.suggestFix("c1");
    expect(invoke).not.toHaveBeenCalled();
    expect(messages(deps)).toEqual([
      "Nimbus: src/a.ts could not be read, so no fix was requested.",
    ]);
  });

  test("Draft reply names a binary one in the preview and sends no code", async () => {
    const { invoke, cmds } = harness({
      ...unopenable,
      looksBinary: vi.fn().mockResolvedValue(true),
    });
    await cmds.draftReply("c1");
    const [prompt, , meta] = invoke.mock.calls[0] ?? [];
    expect(meta.files).toEqual([{ name: "src/a.ts", note: "binary · code not sent" }]);
    expect(prompt).not.toContain("line 1");
  });
});
