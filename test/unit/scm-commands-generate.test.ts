// Generate Tests and Generate Docstrings.

import { describe, expect, test } from "vitest";
import { createScmCommands, type ScmCommandDeps } from "../../src/scm/commands.js";
import { harness } from "./helpers/scm-commands-harness.js";

interface FakeEditorOpts {
  text?: string;
  fileName?: string;
  languageId?: string;
  selectionText?: string;
}

// Only stubs activeTextEditor/selection — the message methods
// (showErrorMessage/showWarningMessage/showInformationMessage/withProgress)
// are left for harness()'s defaultWindow to supply, merged on top of this, so
// they keep recording into h.errors/h.warns/h.infos.
function editorDeps(opts: FakeEditorOpts = {}): Partial<ScmCommandDeps> {
  const text = opts.text ?? "const a = 1;\nconst b = 2;\n";
  const selectionText = opts.selectionText;
  return {
    window: {
      activeTextEditor: {
        document: {
          getText: (range?: unknown) => (range === undefined ? text : (selectionText ?? "")),
          fileName: opts.fileName ?? "/home/dev/proj/src/a.ts",
          languageId: opts.languageId ?? "typescript",
          uri: { scheme: "file" },
        },
        selection: { isEmpty: selectionText === undefined, active: { line: 0 } },
      },
    } as unknown as ScmCommandDeps["window"],
  };
}

describe("generateTests", () => {
  test("opens an untitled buffer named for the source file", async () => {
    const untitled: Array<{ fileName: string; content: string }> = [];
    const h = harness({
      ...editorDeps(),
      client: () => ({ agentInvoke: async () => ({ reply: "```ts\ntest('a', () => {});\n```" }) }),
      openUntitled: async (o) => {
        untitled.push(o);
      },
    });
    await createScmCommands(h.deps).generateTests();
    expect(untitled[0]?.fileName).toBe("a.test.ts");
    expect(untitled[0]?.content).toBe("test('a', () => {});");
  });

  test("redacts the absolute source path out of the prompt", async () => {
    const h = harness({
      ...editorDeps({ fileName: "/home/alice/secret-client/src/a.ts" }),
      client: () => ({
        agentInvoke: async (input: string) => {
          h.invoked.push(input);
          return { reply: "code" };
        },
      }),
    });
    await createScmCommands(h.deps).generateTests();
    expect(h.invoked[0]).toContain("File: a.ts");
    expect(h.invoked[0]).not.toContain("/home/alice");
  });

  test("errors with no active editor", async () => {
    const h = harness();
    await createScmCommands(h.deps).generateTests();
    expect(h.errors[0]).toContain("open a file");
  });

  test("errors when disconnected", async () => {
    const h = harness({ ...editorDeps(), client: () => undefined });
    await createScmCommands(h.deps).generateTests();
    expect(h.errors[0]).toContain("not connected");
  });

  test("clamps whole-file context over the limit and marks the prompt truncated", async () => {
    const big = "x".repeat(60_000);
    const h = harness({
      ...editorDeps({ text: big }),
      client: () => ({
        agentInvoke: async (input: string) => {
          h.invoked.push(input);
          return { reply: "code" };
        },
      }),
    });
    await createScmCommands(h.deps).generateTests();
    expect(h.invoked[0]).toContain("(truncated)");
    expect(h.warns.some((w) => w.includes("truncated"))).toBe(true);
  });

  test("opens no buffer when the agent returns no reply, and says so", async () => {
    const untitled: Array<{ fileName: string; content: string }> = [];
    const h = harness({
      ...editorDeps(),
      client: () => ({ agentInvoke: async () => ({}) }),
      openUntitled: async (o) => {
        untitled.push(o);
      },
    });
    await createScmCommands(h.deps).generateTests();
    expect(untitled).toEqual([]);
    expect(h.infos).toEqual(["Nimbus: the agent returned no reply."]);
    expect(h.errors).toEqual([]);
  });
});

describe("generateDocstrings", () => {
  test("diffs the original against the annotated whole file", async () => {
    const diffs: Array<{ title: string; left: string; right: string; fileName: string }> = [];
    const h = harness({
      ...editorDeps({ text: "def f(): pass\n", languageId: "python", fileName: "/p/a.py" }),
      client: () => ({
        agentInvoke: async () => ({ reply: '```python\ndef f():\n    """Doc."""\n    pass\n```' }),
      }),
      openDiff: async (o) => {
        diffs.push(o);
      },
    });
    await createScmCommands(h.deps).generateDocstrings();
    expect(diffs[0]?.left).toBe("def f(): pass\n");
    expect(diffs[0]?.right).toContain('"""Doc."""');
    // The basename carries the extension, which is how the opener gets
    // highlighting — and it must never carry the directory.
    expect(diffs[0]?.fileName).toBe("a.py");
    expect(diffs[0]?.title).toContain("a.py");
    expect(diffs[0]?.title).not.toContain("/p/");
  });

  test("diffs whole-file instead of splicing when the reply echoes the whole file", async () => {
    const full =
      "import { thing } from './somewhere-else';\nconst selected = 1;\nexport default selected;\n";
    const diffs: Array<{ left: string; right: string }> = [];
    const start = full.indexOf("const selected");
    const h = harness({
      ...editorDeps({ text: full, selectionText: "const selected = 1;" }),
      selectionOffsets: () => ({ start, end: start + "const selected = 1;".length }),
      client: () => ({
        // The agent ignored the instruction and returned the entire file.
        agentInvoke: async () => ({ reply: `\`\`\`ts\n// doc\n${full}\`\`\`` }),
      }),
      openDiff: async (o) => {
        diffs.push({ left: o.left, right: o.right });
      },
    });
    await createScmCommands(h.deps).generateDocstrings();
    // Spliced, this would have duplicated the import and the export line.
    expect(diffs[0]?.right.match(/somewhere-else/g)).toHaveLength(1);
    expect(diffs[0]?.right).toContain("// doc");
  });

  test("splices a selection rewrite back into the full document", async () => {
    const diffs: Array<{ left: string; right: string }> = [];
    const h = harness({
      ...editorDeps({ text: "AAA\nBBB\nCCC\n", selectionText: "BBB" }),
      selectionOffsets: () => ({ start: 4, end: 7 }),
      client: () => ({ agentInvoke: async () => ({ reply: "```ts\n// doc\nBBB\n```" }) }),
      openDiff: async (o) => {
        diffs.push({ left: o.left, right: o.right });
      },
    });
    await createScmCommands(h.deps).generateDocstrings();
    expect(diffs[0]?.left).toBe("AAA\nBBB\nCCC\n");
    expect(diffs[0]?.right).toBe("AAA\n// doc\nBBB\nCCC\n");
  });

  test("captures selection offsets before the agent call, not after", async () => {
    // agentInvoke is uncancellable and can run for seconds; if the user moves
    // the cursor/selection meanwhile, a *post*-invoke read of selectionOffsets
    // would return a stale/bogus range for a document that, at t0, held a
    // real selection. The fixture below returns the real offsets only until
    // agentInvoke resolves, then switches to a different (wrong) range —
    // pinning that the splice uses the t0 value, not a t1 re-read.
    const diffs: Array<{ left: string; right: string }> = [];
    let invokeFinished = false;
    const h = harness({
      ...editorDeps({ text: "AAA\nBBB\nCCC\n", selectionText: "BBB" }),
      selectionOffsets: () => (invokeFinished ? { start: 0, end: 3 } : { start: 4, end: 7 }),
      client: () => ({
        agentInvoke: async () => {
          invokeFinished = true;
          return { reply: "```ts\n// doc\nBBB\n```" };
        },
      }),
      openDiff: async (o) => {
        diffs.push({ left: o.left, right: o.right });
      },
    });
    await createScmCommands(h.deps).generateDocstrings();
    expect(diffs[0]?.left).toBe("AAA\nBBB\nCCC\n");
    expect(diffs[0]?.right).toBe("AAA\n// doc\nBBB\nCCC\n");
  });

  test("falls back to a read-only tab when selection offsets are unavailable", async () => {
    const h = harness({
      ...editorDeps({ text: "AAA\n", selectionText: "AAA" }),
      selectionOffsets: () => undefined,
      client: () => ({ agentInvoke: async () => ({ reply: "```ts\n// doc\nAAA\n```" }) }),
    });
    await createScmCommands(h.deps).generateDocstrings();
    expect(h.opened[0]?.title).toBe("Nimbus docstrings.md");
  });

  test("errors with no active editor", async () => {
    const h = harness();
    await createScmCommands(h.deps).generateDocstrings();
    expect(h.errors[0]).toContain("open a file");
  });

  test("opens no diff when the agent returns no reply, and says so", async () => {
    const diffs: unknown[] = [];
    const h = harness({
      ...editorDeps({ text: "def f(): pass\n", languageId: "python", fileName: "/p/a.py" }),
      client: () => ({ agentInvoke: async () => ({ reply: "   " }) }),
      openDiff: async (o) => {
        diffs.push(o);
      },
    });
    await createScmCommands(h.deps).generateDocstrings();
    expect(diffs).toEqual([]);
    expect(h.opened).toEqual([]);
    expect(h.infos).toEqual(["Nimbus: the agent returned no reply."]);
  });
});
