import { describe, expect, test } from "vitest";

import {
  collectCandidates,
  enclosingFunction,
  type FunctionCandidate,
  type FunctionKind,
  parseLensArg,
  pickWriteLevel,
  rematch,
  type SymbolKindName,
  type SymbolNode,
  wholeLines,
} from "../../src/codelens/symbols.js";

function n(
  name: string,
  kind: SymbolKindName,
  container: string,
  startLine: number,
  endLine: number,
  children: SymbolNode[] = [],
): SymbolNode {
  return { name, kind, container, startLine, endLine, children };
}

function c(
  name: string,
  kind: FunctionKind,
  container: string,
  startLine: number,
  endLine: number,
): FunctionCandidate {
  return { name, kind, container, startLine, endLine };
}

describe("collectCandidates", () => {
  test("no symbols, no candidates", () => {
    expect(collectCandidates([])).toEqual([]);
  });

  test("two declarators on one line: one candidate, the first", () => {
    const nodes = [
      n("a", "function", "", 3, 3),
      n("b", "function", "", 3, 3),
      n("c", "function", "", 5, 5),
    ];
    expect(collectCandidates(nodes).map((x) => x.name)).toEqual(["a", "c"]);
  });

  test("keeps methods and constructors in a class, drops a function nested in a function", () => {
    const tree = [
      n("A", "other", "", 0, 20, [
        n("m", "method", "A", 1, 5, [n("inner", "function", "m", 2, 3)]),
        n("A", "constructor", "A", 6, 8),
      ]),
      n("f", "function", "", 22, 30),
      n("v", "other", "", 31, 31),
    ];
    expect(collectCandidates(tree)).toEqual([
      c("m", "method", "A", 1, 5),
      c("A", "constructor", "A", 6, 8),
      c("f", "function", "", 22, 30),
    ]);
  });

  test("the flat SymbolInformation shape gives the same candidates as the tree", () => {
    const flat = [
      n("A", "other", "", 0, 20),
      n("m", "method", "A", 1, 5),
      n("inner", "function", "m", 2, 3),
      n("A", "constructor", "A", 6, 8),
      n("f", "function", "", 22, 30),
      n("v", "other", "", 31, 31),
    ];
    expect(collectCandidates(flat)).toEqual([
      c("m", "method", "A", 1, 5),
      c("A", "constructor", "A", 6, 8),
      c("f", "function", "", 22, 30),
    ]);
  });

  test("identical ranges keep exactly one", () => {
    expect(collectCandidates([n("a", "function", "", 0, 3), n("b", "function", "", 0, 3)])).toEqual(
      [c("a", "function", "", 0, 3)],
    );
  });

  test("a function sharing a start line with a longer one is contained in it", () => {
    expect(collectCandidates([n("a", "function", "", 0, 0), n("b", "function", "", 0, 2)])).toEqual(
      [c("b", "function", "", 0, 2)],
    );
  });

  test("functions sharing only a boundary line both survive", () => {
    expect(collectCandidates([n("a", "function", "", 0, 4), n("b", "function", "", 4, 9)])).toEqual(
      [c("a", "function", "", 0, 4), c("b", "function", "", 4, 9)],
    );
  });

  test("output is in document order", () => {
    expect(
      collectCandidates([n("f", "function", "", 22, 30), n("g", "function", "", 1, 2)]),
    ).toEqual([c("g", "function", "", 1, 2), c("f", "function", "", 22, 30)]);
  });
});

describe("enclosingFunction", () => {
  const a = c("a", "function", "", 0, 4);
  const b = c("b", "function", "", 4, 9);
  test.each([
    [2, a],
    [0, a],
    [4, b],
    [9, b],
    [10, undefined],
  ])("line %i", (line, expected) => {
    expect(enclosingFunction([a, b], line)).toEqual(expected);
  });

  test("no candidates", () => {
    expect(enclosingFunction([], 0)).toBeUndefined();
  });
});

describe("rematch", () => {
  test("an exact match in its own container", () => {
    const aInit = c("init", "method", "A", 10, 15);
    expect(rematch([aInit, c("init", "method", "B", 900, 905)], aInit)).toEqual(aInit);
  });

  test("moved out of range but unique: still that function", () => {
    expect(rematch([c("init", "method", "A", 12, 17)], c("init", "method", "A", 40, 45))).toEqual(
      c("init", "method", "A", 12, 17),
    );
  });

  test("several overlap: the nearest start wins", () => {
    expect(
      rematch(
        [c("f", "function", "", 0, 3), c("f", "function", "", 10, 20)],
        c("f", "function", "", 2, 12),
      ),
    ).toEqual(c("f", "function", "", 0, 3));
  });

  test("an overlap tie goes to the earlier", () => {
    expect(
      rematch(
        [c("f", "function", "", 3, 6), c("f", "function", "", 7, 9)],
        c("f", "function", "", 5, 8),
      ),
    ).toEqual(c("f", "function", "", 3, 6));
  });

  test("moved and ambiguous: nothing", () => {
    expect(
      rematch(
        [c("f", "function", "", 0, 3), c("f", "function", "", 10, 20)],
        c("f", "function", "", 50, 55),
      ),
    ).toBeUndefined();
  });

  test("deleted, with a same-named function in another container: nothing", () => {
    expect(
      rematch([c("init", "method", "B", 900, 905)], c("init", "method", "A", 10, 15)),
    ).toBeUndefined();
  });

  test("renamed: nothing", () => {
    expect(
      rematch([c("g", "function", "", 10, 15)], c("f", "function", "", 10, 15)),
    ).toBeUndefined();
  });

  test("a kind mismatch: nothing", () => {
    expect(rematch([c("f", "method", "", 10, 15)], c("f", "function", "", 10, 15))).toBeUndefined();
  });
});

describe("wholeLines", () => {
  test.each([
    ["a\nb\nc", 1, 2, "b\nc"],
    ["a\r\nb\r\nc\r\n", 0, 1, "a\r\nb\r\n"],
    ["one", 0, 0, "one"],
    ["a\nb\n", 1, 1, "b\n"],
    ["a\nb", 1, 7, "b"],
  ])("%j lines %i-%i", (text, start, end, expected) => {
    expect(wholeLines(text, start, end)).toBe(expected);
  });
});

describe("parseLensArg", () => {
  const good = {
    path: "/p/a.ts",
    name: "f",
    kind: "function",
    container: "",
    startLine: 1,
    endLine: 3,
  };

  test("a well-formed argument", () => {
    expect(parseLensArg(good)).toEqual(good);
  });

  const { path: _path, ...noPath } = good;
  test.each([
    ["missing path", noPath],
    ["a non-function kind", { ...good, kind: "class" }],
    ["a string line", { ...good, startLine: "1" }],
    ["end before start", { ...good, endLine: 0 }],
    ["a negative line", { ...good, startLine: -1 }],
    ["a fractional line", { ...good, startLine: 1.5 }],
    ["null", null],
    ["a string", "x"],
  ])("%s", (_label, value) => {
    expect(parseLensArg(value)).toBeUndefined();
  });
});

describe("pickWriteLevel", () => {
  // The setting is window-scoped, so there is no folder level to write to.
  test("a workspace value", () => {
    expect(pickWriteLevel({ workspaceValue: false })).toBe("workspace");
  });
  test("a folder value alone never picks a folder level", () => {
    expect(pickWriteLevel({ workspaceFolderValue: false } as never)).toBe("global");
  });
  test("nothing set: global", () => {
    expect(pickWriteLevel({})).toBe("global");
    expect(pickWriteLevel(undefined)).toBe("global");
  });
});
