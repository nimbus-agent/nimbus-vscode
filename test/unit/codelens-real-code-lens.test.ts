import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { toggleCodeLensSetting, toSymbolNodes } from "../../src/codelens/real-code-lens.js";
import { DOC, provider } from "./helpers/code-lens-fakes.js";
import {
  type CodeLens,
  ConfigurationTarget,
  commands,
  languages,
  workspace,
} from "./vscode-stub.js";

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

  test("a constructor keeps its own kind", () => {
    const range = { start: { line: 1 }, end: { line: 2 } };
    expect(toSymbolNodes([{ name: "constructor", kind: 8, range, children: [] }])[0]?.kind).toBe(
      "constructor",
    );
  });

  test("an entry with no usable range is skipped, in a tree and in a flat list", () => {
    const at = { line: 1 };
    expect(
      toSymbolNodes([
        { name: "none", kind: 11, children: [] },
        { name: "no end", kind: 11, range: { start: at }, children: [] },
        { name: "no line", kind: 11, range: { start: {}, end: at }, children: [] },
        { name: "flat, none", kind: 11, location: null },
        { name: "flat, no start", kind: 11, location: { range: { end: at } } },
      ]),
    ).toEqual([]);
  });

  test("undefined and junk give nothing", () => {
    expect(toSymbolNodes(undefined)).toEqual([]);
    expect(toSymbolNodes([{ name: 3 }, null])).toEqual([]);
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
