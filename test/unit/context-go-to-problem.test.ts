import { describe, expect, test } from "vitest";

import {
  type GoToProblemDeps,
  goToProblem,
  type ProblemEditorLike,
} from "../../src/context/go-to-problem.js";

interface Fake {
  deps: GoToProblemDeps;
  calls: string[];
  debug: string[];
}

function fake(editor: Partial<ProblemEditorLike> | undefined, relative = "src/a.ts"): Fake {
  const calls: string[] = [];
  const debug: string[] = [];
  const full: ProblemEditorLike | undefined =
    editor === undefined
      ? undefined
      : {
          scheme: "file",
          fileName: "/w/src/a.ts",
          lineCount: 10,
          lineLength: () => 12,
          focus: async () => {
            calls.push("focus");
          },
          select: (line, character) => {
            calls.push(`select ${line}:${character}`);
          },
          ...editor,
        };
  return {
    calls,
    debug,
    deps: {
      activeEditor: () => full,
      relativeRef: () => relative,
      quickFix: async () => {
        calls.push("quickFix");
      },
      log: { debug: (m) => debug.push(m) },
    },
  };
}

const TARGET = { ref: "src/a.ts", line: 4, character: 2 };

describe("goToProblem", () => {
  test("focuses the editor, then selects the diagnostic, then opens the lightbulb", async () => {
    const f = fake({});
    await goToProblem(TARGET, f.deps);
    expect(f.calls).toEqual(["focus", "select 4:2", "quickFix"]);
  });

  test("clamps a line past the end to the last line", async () => {
    const f = fake({});
    await goToProblem({ ...TARGET, line: 99 }, f.deps);
    expect(f.calls).toContain("select 9:2");
  });

  test("clamps a character past the line's end to its length", async () => {
    const f = fake({});
    await goToProblem({ ...TARGET, character: 500 }, f.deps);
    expect(f.calls).toContain("select 4:12");
  });

  test.each<[string, Fake]>([
    ["no active editor", fake(undefined)],
    ["an untitled document", fake({ scheme: "untitled" })],
    ["a different file", fake({}, "src/other.ts")],
  ])("does nothing with %s", async (_name, f) => {
    await goToProblem(TARGET, f.deps);
    expect(f.calls).toEqual([]);
    expect(f.debug).toHaveLength(1);
  });

  test("does nothing with an invalid argument", async () => {
    const f = fake({});
    await goToProblem({}, f.deps);
    expect(f.calls).toEqual([]);
  });
});
