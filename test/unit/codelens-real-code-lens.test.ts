import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  fetchFunctionCandidates,
  registerFunctionCodeLens,
  sourceTextOf,
  toggleCodeLensSetting,
  toSymbolNodes,
} from "../../src/codelens/real-code-lens.js";
import { collectCandidates, type SymbolNode } from "../../src/codelens/symbols.js";
import {
  type CodeLens,
  ConfigurationTarget,
  commands,
  languages,
  workspace,
} from "./vscode-stub.js";

function logger() {
  const debug = vi.fn();
  return { log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug }, debug };
}

const DOC = { uri: { fsPath: "/p/a.ts", scheme: "file" } };

function provider(enabled = true) {
  const { log, debug } = logger();
  registerFunctionCodeLens({ enabled: () => enabled, log });
  const p = languages.lastCodeLensProvider;
  if (p === undefined) throw new Error("no CodeLens provider was registered");
  return { p, debug };
}

describe("registerFunctionCodeLens", () => {
  beforeEach(() => {
    languages.lastCodeLensProvider = undefined;
    languages.lastCodeLensSelector = undefined;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("registers for file-scheme documents only", () => {
    provider();
    expect(languages.lastCodeLensSelector).toEqual({ scheme: "file" });
  });

  test("disabled: no lenses, and no symbol lookup", async () => {
    const run = vi.spyOn(commands, "executeCommand");
    const { p } = provider(false);
    expect(await p.provideCodeLenses(DOC, {})).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  test("one lens per function, carrying an address", async () => {
    vi.spyOn(commands, "executeCommand").mockResolvedValue([
      { name: "f", kind: 11, range: { start: { line: 2 }, end: { line: 6 } }, children: [] },
    ] as never);
    const { p } = provider();
    const lenses = (await p.provideCodeLenses(DOC, {})) as CodeLens[];
    expect(lenses).toHaveLength(1);
    expect(lenses[0]?.range.start.line).toBe(2);
    expect(lenses[0]?.command?.title).toBe("$(comment-discussion) Ask Nimbus");
    expect(lenses[0]?.command?.command).toBe("nimbus.attachFunctionToAsk");
    expect(lenses[0]?.command?.arguments).toEqual([
      { path: "/p/a.ts", name: "f", kind: "function", container: "", startLine: 2, endLine: 6 },
    ]);
  });

  test("a throwing symbol provider: no lenses, one debug line", async () => {
    vi.spyOn(commands, "executeCommand").mockRejectedValue(new Error("boom"));
    const { p, debug } = provider();
    expect(await p.provideCodeLenses(DOC, {})).toEqual([]);
    expect(debug).toHaveBeenCalledTimes(1);
  });

  test("a provider returning undefined: no lenses", async () => {
    vi.spyOn(commands, "executeCommand").mockResolvedValue(undefined);
    const { p } = provider();
    expect(await p.provideCodeLenses(DOC, {})).toEqual([]);
  });

  test("lenses refresh on a change to the setting, and only that one", () => {
    let handler: ((e: { affectsConfiguration(s: string): boolean }) => void) | undefined;
    vi.spyOn(workspace, "onDidChangeConfiguration").mockImplementation(((h: typeof handler) => {
      handler = h;
      return { dispose: () => undefined };
    }) as never);
    const { p } = provider();
    const fired = vi.fn();
    p.onDidChangeCodeLenses?.(fired);
    handler?.({ affectsConfiguration: (s) => s === "nimbus.codeLens.enabled" });
    handler?.({ affectsConfiguration: () => false });
    expect(fired).toHaveBeenCalledTimes(1);
  });
});

describe("toSymbolNodes", () => {
  test("a DocumentSymbol tree carries the parent's name as container", () => {
    const nodes = toSymbolNodes([
      {
        name: "A",
        kind: 4,
        range: { start: { line: 0 }, end: { line: 9 } },
        children: [
          { name: "m", kind: 5, range: { start: { line: 1 }, end: { line: 5 } }, children: [] },
        ],
      },
    ]);
    expect(nodes[0]?.kind).toBe("other");
    expect(nodes[0]?.children[0]).toEqual({
      name: "m",
      kind: "method",
      container: "A",
      startLine: 1,
      endLine: 5,
      children: [],
    });
  });

  test("SymbolInformation takes containerName and has no children", () => {
    expect(
      toSymbolNodes([
        {
          name: "m",
          kind: 5,
          containerName: "A",
          location: { range: { start: { line: 1 }, end: { line: 5 } } },
        },
      ]),
    ).toEqual([
      { name: "m", kind: "method", container: "A", startLine: 1, endLine: 5, children: [] },
    ]);
  });

  // What real VS Code returns: executeDocumentSymbolProvider maps every result
  // through MergedInfo, a SymbolInformation that is ALSO a DocumentSymbol — it
  // carries `location` and `containerName: ""` alongside `range` and
  // `children`. Treated as the flat shape, every class member would vanish.
  test("the merged shape VS Code really returns keeps its children", () => {
    const range = (a: number, b: number) => ({ start: { line: a }, end: { line: b } });
    const nodes = toSymbolNodes([
      {
        name: "A",
        kind: 4,
        containerName: "",
        location: { range: range(0, 9) },
        range: range(0, 9),
        selectionRange: range(0, 0),
        children: [
          {
            name: "m",
            kind: 5,
            containerName: "",
            location: { range: range(1, 5) },
            range: range(1, 5),
            selectionRange: range(1, 1),
            children: [],
          },
        ],
      },
    ]);
    expect(nodes[0]?.children[0]).toEqual({
      name: "m",
      kind: "method",
      container: "A",
      startLine: 1,
      endLine: 5,
      children: [],
    });
  });

  // A FLAT provider's results reach us merged too: `children: []` beside the
  // provider's own `containerName`. Dropping it would key A.init and B.init
  // alike, and a stale lens for a deleted A.init could re-match B.init.
  test("a merged flat result keeps the provider's containerName", () => {
    const range = { start: { line: 1 }, end: { line: 5 } };
    expect(
      toSymbolNodes([
        { name: "init", kind: 5, containerName: "A", location: { range }, range, children: [] },
        { name: "init", kind: 5, containerName: "B", location: { range }, range, children: [] },
      ]).map((n) => n.container),
    ).toEqual(["A", "B"]);
  });

  // One.A.init and Two.A.init must not share a key, or deleting one lets its
  // stale lens re-match the other as "unique".
  test("a tree container is the full ancestor path", () => {
    const r = (a: number, b: number) => ({ start: { line: a }, end: { line: b } });
    const ns = (name: string, at: number) => ({
      name,
      kind: 2,
      range: r(at, at + 9),
      children: [
        {
          name: "A",
          kind: 4,
          range: r(at + 1, at + 8),
          children: [{ name: "init", kind: 5, range: r(at + 2, at + 4), children: [] }],
        },
      ],
    });
    const nodes = toSymbolNodes([ns("One", 0), ns("Two", 10)]);
    expect(nodes.map((n) => n.children[0]?.children[0]?.container)).toEqual(["One.A", "Two.A"]);
  });

  test("undefined and junk give nothing", () => {
    expect(toSymbolNodes(undefined)).toEqual([]);
    expect(toSymbolNodes([{ name: 3 }, null])).toEqual([]);
  });
});

describe("arrow-function consts", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const at = (line: number, character: number) => ({ line, character });
  const sym = (name: string, kind: number, s: number, e: number, line = 0) => ({
    name,
    kind,
    range: { start: at(line, s), end: at(line, e) },
    children: [],
  });
  const ts = (text: string) => sourceTextOf(text, "typescript");

  test("a Constant whose initialiser is an arrow becomes a function", () => {
    const text = "export const f = () => 1;";
    expect(toSymbolNodes([sym("f", 13, 13, 25)], "", ts(text))).toEqual([
      { name: "f", kind: "function", container: "", startLine: 0, endLine: 0, children: [] },
    ]);
  });

  test("a Constant with a plain value stays other", () => {
    const nodes = toSymbolNodes([sym("n", 13, 13, 18)], "", ts("export const n = 1;"));
    expect(nodes[0]?.kind).toBe("other");
  });

  test("without a source text a Constant stays other", () => {
    expect(toSymbolNodes([sym("f", 13, 13, 25)])[0]?.kind).toBe("other");
  });

  test("two declarators: each is judged by its own exact range", () => {
    const text = "const a = 1, b = () => {};";
    const nodes = toSymbolNodes([sym("a", 12, 6, 11), sym("b", 12, 13, 25)], "", ts(text));
    expect(nodes.map((x) => x.kind)).toEqual(["other", "function"]);
  });

  test("a destructuring default is not a declaration", () => {
    const text = "const { a = () => {} } = o;";
    expect(toSymbolNodes([sym("a", 13, 8, 20)], "", ts(text))[0]?.kind).toBe("other");
  });

  test("a flat SymbolInformation Constant is promoted too", () => {
    const text = "const f = () => 1;";
    const nodes = toSymbolNodes(
      [
        {
          name: "f",
          kind: 13,
          containerName: "",
          location: { range: { start: at(0, 0), end: at(0, 18) } },
        },
      ],
      "",
      ts(text),
    );
    expect(nodes[0]?.kind).toBe("function");
  });

  test("a Constant nested in a namespace is promoted: the source reaches the recursion", () => {
    const text = "namespace N {\n  export const f = () => 1;\n}";
    const nodes = toSymbolNodes(
      [
        {
          name: "N",
          kind: 3,
          range: { start: at(0, 0), end: at(2, 1) },
          children: [sym("f", 13, 2, 27, 1)],
        },
      ],
      "",
      ts(text),
    );
    expect(nodes[0]?.children[0]?.kind).toBe("function");
  });

  test("sourceTextOf: only the JavaScript/TypeScript family, jsx for the react ones", () => {
    expect(sourceTextOf("x", "python")).toBeUndefined();
    expect(sourceTextOf("x", "javascript")?.jsx).toBe(false);
    expect(sourceTextOf("x", "typescript")?.jsx).toBe(false);
    expect(sourceTextOf("x", "javascriptreact")?.jsx).toBe(true);
    expect(sourceTextOf("x", "typescriptreact")?.jsx).toBe(true);
  });

  test("sourceTextOf: offsets across CRLF and LF, clamped", () => {
    const src = sourceTextOf("ab\r\ncd\nef", "typescript");
    expect(src?.offsetAt(1, 0)).toBe(4);
    expect(src?.offsetAt(2, 1)).toBe(8);
    expect(src?.offsetAt(0, 99)).toBe(2);
    expect(src?.offsetAt(9, 0)).toBe(9);
    expect(src?.offsetAt(-1, 0)).toBe(0);
  });

  const ARROW_DOC = "const f = () => {\n  return 1;\n};\n";
  const ARROW_SYMBOL = {
    name: "f",
    kind: 13,
    range: { start: at(0, 0), end: at(2, 2) },
    children: [],
  };

  test("the provider draws a lens on an arrow const in a TypeScript document", async () => {
    vi.spyOn(commands, "executeCommand").mockResolvedValue([ARROW_SYMBOL] as never);
    const { p } = provider();
    const doc = { ...DOC, languageId: "typescript", getText: () => ARROW_DOC };
    const lenses = (await p.provideCodeLenses(doc, {})) as CodeLens[];
    expect(lenses).toHaveLength(1);
    expect(lenses[0]?.range.start.line).toBe(0);
    expect(lenses[0]?.command?.arguments?.[0]).toMatchObject({ name: "f", kind: "function" });
  });

  test("the same text in another language gets no lens", async () => {
    vi.spyOn(commands, "executeCommand").mockResolvedValue([ARROW_SYMBOL] as never);
    const { p } = provider();
    const doc = { ...DOC, languageId: "python", getText: () => ARROW_DOC };
    expect(await p.provideCodeLenses(doc, {})).toEqual([]);
  });

  test("fetchFunctionCandidates reads the document's text", async () => {
    vi.spyOn(commands, "executeCommand").mockResolvedValue([ARROW_SYMBOL] as never);
    vi.spyOn(workspace, "openTextDocument").mockResolvedValue({
      uri: {},
      languageId: "typescript",
      getText: () => ARROW_DOC,
    });
    const { log } = logger();
    const found = await fetchFunctionCandidates("/p/a.ts", log);
    expect(found).toEqual([
      { name: "f", kind: "function", container: "", startLine: 0, endLine: 2 },
    ]);
  });

  test("fetchFunctionCandidates: an unreadable document means no candidates and one debug line", async () => {
    vi.spyOn(commands, "executeCommand").mockResolvedValue([ARROW_SYMBOL] as never);
    vi.spyOn(workspace, "openTextDocument").mockRejectedValue(new Error("gone"));
    const { log, debug } = logger();
    expect(await fetchFunctionCandidates("/p/a.ts", log)).toEqual([]);
    expect(debug).toHaveBeenCalledTimes(1);
  });
});

describe("toggleCodeLensSetting", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function config(inspected: object, current: boolean) {
    const update = vi.fn(async () => undefined);
    const get = vi.spyOn(workspace, "getConfiguration").mockReturnValue({
      get: () => current,
      inspect: () => inspected,
      update,
    } as never);
    return { update, get };
  }

  test("a workspace override is flipped at the workspace level", async () => {
    const { update } = config({ workspaceValue: false }, false);
    await toggleCodeLensSetting();
    expect(update).toHaveBeenCalledWith("codeLens.enabled", true, ConfigurationTarget.Workspace);
  });

  test("nothing set: written globally", async () => {
    const { update } = config({}, true);
    await toggleCodeLensSetting();
    expect(update).toHaveBeenCalledWith("codeLens.enabled", false, ConfigurationTarget.Global);
  });

  // The setting is window-scoped (no `scope` in package.json), and VS Code
  // rejects a folder-level write for one — while a single-folder workspace's
  // scoped inspect() can still report the workspace value as a folder value.
  // So the toggle never targets the folder level.
  test("a folder-looking value is still written at the workspace level", async () => {
    const { update } = config({ workspaceFolderValue: false, workspaceValue: false }, false);
    // The old wiring passed the active file here, scoping the read — which is
    // what surfaced the folder value. An argument, if any caller still passes
    // one, must change nothing.
    await (toggleCodeLensSetting as (path?: string) => Promise<void>)("/p/a.ts");
    expect(update).toHaveBeenCalledWith("codeLens.enabled", true, ConfigurationTarget.Workspace);
  });
});

describe("class-field and object-literal arrows", () => {
  // What VS Code's TypeScript provider sends: a class property is a Property (Field is
  // accepted too), and an object member with a function value is already a Method.
  const K = {
    Class: 4,
    Method: 5,
    Property: 6,
    Field: 7,
    Interface: 10,
    Function: 11,
    Constant: 13,
  } as const;
  // One-line documents: a node's range is where `snippet` occurs at or after `from`.
  const node = (
    text: string,
    name: string,
    kind: number | undefined,
    snippet: string,
    children: unknown[] = [],
    from = 0,
  ) => {
    const i = text.indexOf(snippet, from);
    if (i < 0) throw new Error(`no ${snippet}`);
    return {
      name,
      ...(kind === undefined ? {} : { kind }),
      range: { start: { line: 0, character: i }, end: { line: 0, character: i + snippet.length } },
      children,
    };
  };
  const lensed = (nodes: readonly SymbolNode[]): string[] =>
    nodes.flatMap((n) => [
      ...(n.kind === "other" ? [] : [`${n.name}:${n.kind}`]),
      ...lensed(n.children),
    ]);
  const run = (text: string, tree: unknown[], lang = "typescript") =>
    lensed(toSymbolNodes(tree, "", sourceTextOf(text, lang)));

  test("a class field holding an arrow is a method, as a Field or a Property", () => {
    const text = "class C { private readonly handle = async () => {} }";
    for (const kind of [K.Field, K.Property]) {
      const tree = [
        node(text, "C", K.Class, text, [
          node(text, "handle", kind, "private readonly handle = async () => {}"),
        ]),
      ];
      expect(run(text, tree)).toEqual(["handle:method"]);
    }
  });

  test("a TypeScript interface's method signature gets none: it has no body", () => {
    const text = "interface I { onSave(): void; run(x: number): void }";
    const tree = [
      node(text, "I", K.Interface, text, [
        node(text, "onSave", K.Method, "onSave(): void;"),
        node(text, "run", K.Method, "run(x: number): void"),
      ]),
    ];
    expect(run(text, tree)).toEqual([]);
  });

  test("another language's interface methods keep their lens (a Java default method has a body)", () => {
    const text = "interface I { default void run() {} }";
    const tree = [node(text, "I", K.Interface, text, [node(text, "run", K.Method, "run() {}")])];
    expect(lensed(toSymbolNodes(tree, "", sourceTextOf(text, "java")))).toEqual(["run:method"]);
  });

  test("abstract and declare fields get none", () => {
    for (const text of [
      "abstract class C { abstract h = () => {} }",
      "class C { declare h = () => {} }",
    ]) {
      const member = text.slice(text.indexOf("{ ") + 2, text.lastIndexOf(" }"));
      expect(
        run(text, [node(text, "C", K.Class, text, [node(text, "h", K.Field, member)])]),
      ).toEqual([]);
    }
  });

  test("a type is never lensed: a field's object type, an interface's nested member", () => {
    const a = "class C { opts: { h: () => void } }";
    expect(
      run(a, [
        node(a, "C", K.Class, a, [
          node(a, "opts", K.Field, "opts: { h: () => void }", [
            node(a, "h", K.Property, "h: () => void"),
          ]),
        ]),
      ]),
    ).toEqual([]);
    const b = "interface I { a: { h: () => void } }";
    expect(
      run(b, [
        node(b, "I", K.Interface, b, [
          node(b, "a", K.Property, "a: { h: () => void }", [
            node(b, "h", K.Property, "h: () => void"),
          ]),
        ]),
      ]),
    ).toEqual([]);
  });

  test("an annotated variable: the type's member is not lensed, the value's is", () => {
    const text = "const x: { h: () => void } = { h: () => 1 };";
    const typeH = node(text, "h", K.Property, "h: () => void");
    const valueH = node(text, "h", K.Method, "h: () => 1");
    expect(
      run(text, [
        node(text, "x", K.Constant, "x: { h: () => void } = { h: () => 1 }", [typeH, valueH]),
      ]),
    ).toEqual(["h:method"]);
  });

  test("object members in values: a const, a nested object, a class field's object", () => {
    const a = "const o = { a: () => 1, b: { h: function () {} }, n: 1 };";
    const tree = [
      node(a, "o", K.Constant, "o = { a: () => 1, b: { h: function () {} }, n: 1 }", [
        node(a, "a", K.Method, "a: () => 1"),
        node(a, "b", K.Property, "b: { h: function () {} }", [
          node(a, "h", K.Method, "h: function () {}"),
        ]),
        node(a, "n", K.Property, "n: 1"),
      ]),
    ];
    expect(run(a, tree)).toEqual(["a:method", "h:method"]);
    const c = "class C { opts = { h: () => 1 } }";
    expect(
      run(c, [
        node(c, "C", K.Class, c, [
          node(c, "opts", K.Property, "opts = { h: () => 1 }", [
            node(c, "h", K.Method, "h: () => 1"),
          ]),
        ]),
      ]),
    ).toEqual(["h:method"]);
  });

  test("a getter reported as a Property is not a function", () => {
    const text = "const o = { get x(): () => void { return () => {}; } };";
    const member = "get x(): () => void { return () => {}; }";
    expect(
      run(text, [
        node(text, "o", K.Constant, text.slice(6, -1), [node(text, "x", K.Property, member)]),
      ]),
    ).toEqual([]);
  });

  test("no source (another language), the flat shape, or an absent kind: none", () => {
    const text = "const o = { a: () => 1 };";
    const tree = [
      node(text, "o", K.Constant, "o = { a: () => 1 }", [
        node(text, "a", K.Property, "a: () => 1"),
      ]),
    ];
    expect(run(text, tree, "python")).toEqual([]);
    const noKind = [
      node(text, "o", undefined, "o = { a: () => 1 }", [node(text, "a", K.Property, "a: () => 1")]),
    ];
    expect(run(text, noKind)).toEqual([]);
  });

  // TypeScript walks a call's type arguments and an `as`/`satisfies` type,
  // so their type members arrive as Property children after the `=`.
  test("a type member after a value's = is never lensed", () => {
    const a = "const ref = useRef<{ focus: () => void }>(null);";
    expect(
      run(a, [
        node(a, "ref", K.Constant, "ref = useRef<{ focus: () => void }>(null)", [
          node(a, "focus", K.Property, "focus: () => void"),
        ]),
      ]),
    ).toEqual([]);
    const b = "const api = {} as { get: () => X };";
    expect(
      run(b, [
        node(b, "api", K.Constant, "api = {} as { get: () => X }", [
          node(b, "get", K.Property, "get: () => X"),
        ]),
      ]),
    ).toEqual([]);
    const c = "class C { private ref = createRef<{ focus: () => void }>(); }";
    expect(
      run(c, [
        node(c, "C", K.Class, c, [
          node(c, "ref", K.Property, "private ref = createRef<{ focus: () => void }>()", [
            node(c, "focus", K.Property, "focus: () => void"),
          ]),
        ]),
      ]),
    ).toEqual([]);
  });

  test("a class expression's members are children of a variable: no lens on its declarations", () => {
    const text = "const M = class extends B { cb!: () => void; onX: (e: E) => void; };";
    const tree = [
      node(text, "M", K.Constant, text.slice(6, -1), [
        node(text, "cb", K.Property, "cb!: () => void"),
        node(text, "onX", K.Property, "onX: (e: E) => void"),
      ]),
    ];
    expect(run(text, tree)).toEqual([]);
  });

  test("a decorator argument or a field named abstract does not hide a field's lens", () => {
    for (const member of ["@Input('declare') h = () => {}", "abstract = () => {}"]) {
      const text = `class C { ${member} }`;
      const name = member.startsWith("@") ? "h" : "abstract";
      expect(
        run(text, [node(text, "C", K.Class, text, [node(text, name, K.Property, member)])]),
      ).toEqual([`${name}:method`]);
    }
  });

  test("an object member inside a function gets no lens (the nested rule)", () => {
    const text = "function f() { const o = { a: () => 1 }; }";
    const tree = [
      node(text, "f", K.Function, text, [
        node(text, "o", K.Constant, "o = { a: () => 1 }", [
          node(text, "a", K.Method, "a: () => 1"),
        ]),
      ]),
    ];
    expect(
      collectCandidates(toSymbolNodes(tree, "", sourceTextOf(text, "typescript"))).map(
        (c) => c.name,
      ),
    ).toEqual(["f"]);
  });
});
