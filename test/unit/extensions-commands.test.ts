import {
  JsonRpcError,
  type RegistryInfoResult,
  type RegistryListResult,
  type RegistrySearchResult,
} from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { CommandUi } from "../../src/command-ui.js";
import {
  EXTENSIONS_DEMO,
  EXTENSIONS_METHOD,
  EXTENSIONS_UNSUPPORTED,
  type ExtensionsClientLike,
} from "../../src/extensions/client.js";
import { createExtensionsCommands } from "../../src/extensions/commands.js";
import {
  extensionTitle,
  REGISTRIES_TITLE,
  renderExtension,
  renderRegistries,
} from "../../src/extensions/render.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { hit, info, NOW } from "./extensions-fixtures.js";

const SECRET = "https://secret-url.example/x";
const demo = () =>
  new JsonRpcError("ERR_DEMO_FORBIDDEN: no", -32000, {
    code: "ERR_DEMO_FORBIDDEN",
    kind: "demo_forbidden",
  });
const missing = () => new JsonRpcError("Method not found", -32601, undefined);
const timeout = () => new Error("IPC request timed out after 60000ms: registry.search");
const registryErr = (t: string) => new JsonRpcError(`${t}: failed at ${SECRET}`, -32000, undefined);

type Answer<T> = T | Error | (() => Promise<T>);

function answer<T>(a: Answer<T>): Promise<T> {
  if (a instanceof Error) return Promise.reject(a);
  if (typeof a === "function") return (a as () => Promise<T>)();
  return Promise.resolve(a);
}

const SEARCH: RegistrySearchResult = { results: [hit()], errors: [] };
const LIST: RegistryListResult = { registries: [] };

function setup(
  o: {
    inputs?: Array<string | undefined>;
    picks?: string[];
    buttons?: string[];
    search?: Array<Answer<RegistrySearchResult>>;
    info?: Array<Answer<RegistryInfoResult>>;
    list?: Array<Answer<RegistryListResult>>;
  } = {},
) {
  const inputs = [...(o.inputs ?? ["notion"])];
  const picks = [...(o.picks ?? ["Your registries", "Notion"])];
  const buttons = [...(o.buttons ?? [])];
  const searches = [...(o.search ?? [SEARCH])];
  const infos = [...(o.info ?? [info()])];
  const lists = [...(o.list ?? [LIST])];
  const opened: Array<[string, string]> = [];
  const messages: Array<[string, string, string[]]> = [];
  const pickCalls: Array<{ labels: string[]; details: string[]; placeHolder: string }> = [];
  const progress: string[] = [];
  const logs: string[] = [];
  const calls: Array<[string, unknown, unknown]> = [];
  const order: string[] = [];
  const msg =
    (kind: string) =>
    async (m: string, ...items: string[]) => {
      messages.push([kind, m, items]);
      order.push(kind);
      return items.length > 0 ? buttons.shift() : undefined;
    };
  const ui: CommandUi = {
    pick: (async (
      items: readonly { label: string; detail?: string }[],
      opts: { placeHolder: string },
    ) => {
      pickCalls.push({
        labels: items.map((i) => i.label),
        details: items.map((i) => i.detail ?? ""),
        placeHolder: opts.placeHolder,
      });
      order.push("pick");
      const label = picks.shift();
      return items.find((i) => i.label === label);
    }) as CommandUi["pick"],
    input: async () => inputs.shift(),
    withProgress: async (t, body) => {
      progress.push(t);
      return body();
    },
    open: async (t, c) => {
      opened.push([t, c]);
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => NOW,
    safeUrl: (u) => (u.startsWith("https://") ? u : undefined),
    log: {
      error: (m: string) => logs.push(m),
      warn: (m: string) => logs.push(m),
      info: (m: string) => logs.push(m),
      debug: () => undefined,
    },
  };
  let client: ExtensionsClientLike | undefined;
  const make = (): ExtensionsClientLike => ({
    registrySearch: (p, opts) => {
      calls.push(["search", p, opts]);
      return answer(searches.shift() ?? SEARCH);
    },
    registryInfo: (p, opts) => {
      calls.push(["info", p, opts]);
      return answer(infos.shift() ?? info());
    },
    registryList: () => {
      calls.push(["list", undefined, undefined]);
      return answer(lists.shift() ?? LIST);
    },
  });
  client = make();
  const latch = createUnsupportedLatch();
  const cmds = createExtensionsCommands({ ...ui, client: () => client, latch });
  return {
    ui,
    opened,
    messages,
    pickCalls,
    progress,
    logs,
    calls,
    order,
    latch,
    cmds,
    replace: () => {
      client = make();
    },
    disconnect: () => {
      client = undefined;
    },
  };
}

describe("search Nimbus extensions", () => {
  it("searches your registries, then opens the chosen entry", async () => {
    const t = setup();
    await t.cmds.search();
    expect(t.calls[0]).toEqual(["search", { query: "notion" }, { timeoutMs: 60_000 }]);
    expect(
      t.calls
        .slice(1)
        .map((c) => c[0])
        .sort(),
    ).toEqual(["info", "list"]);
    expect(t.calls.find((c) => c[0] === "info")?.slice(1)).toEqual([
      { id: "com.example.notion", registry: "main" },
      { timeoutMs: 60_000 },
    ]);
    expect(t.opened).toEqual([
      [
        extensionTitle("Notion", "com.example.notion"),
        renderExtension(info(), "Notion", false, new Set(), NOW, t.ui.safeUrl),
      ],
    ]);
    expect(t.pickCalls[0]?.details.join(" ")).toContain("egress ledger");
    expect(t.pickCalls[1]?.placeHolder).toContain("fetches its manifest");
  });

  it("the public registry adds includeBuiltin", async () => {
    const t = setup({ picks: ["Your registries and the public registry", "Notion"] });
    await t.cmds.search();
    expect(t.calls[0]?.[1]).toEqual({ query: "notion", includeBuiltin: true });
  });

  it("a listed registry reaches the tab", async () => {
    const t = setup({
      list: [
        {
          registries: [
            {
              name: "main",
              url: "u",
              rootFingerprint: "f",
              extensionCount: null,
              lastFetchedAt: null,
              generatedAt: "x",
              stale: false,
            },
          ],
        },
      ],
    });
    await t.cmds.search();
    expect(t.opened[0]?.[1]).toContain("--registry main");
  });

  it("a failed registry list opens the tab without an install command", async () => {
    const t = setup({ list: [new Error("boom")] });
    await t.cmds.search();
    expect(t.opened[0]?.[1]).not.toContain("nimbus extension install com.example.notion\n");
    expect(t.opened[0]?.[1]).toContain("could not read your registries");
  });

  it("an unusable name and id title the tab Extension.md", async () => {
    const t = setup({
      picks: ["Your registries", "an extension (name not shown)"],
      search: [{ results: [hit({ name: " ", id: "dana@example.com" })], errors: [] }],
    });
    await t.cmds.search();
    expect(t.opened[0]?.[0]).toBe("Extension.md");
  });

  it("an empty search of your registries suggests the public one", async () => {
    const t = setup({ search: [{ results: [], errors: [] }] });
    await t.cmds.search();
    expect(t.messages[0]?.[1]).toContain("and the public registry");
  });

  it("registry names in the warning lose their brackets", async () => {
    const t = setup({
      search: [{ results: [], errors: [{ registry: "[x](command:y)", error: "e" }] }],
    });
    await t.cmds.search();
    expect(t.messages[0]?.[1]).not.toContain("](");
  });

  it("cancelling the input or the where-pick sends nothing", async () => {
    const a = setup({ inputs: [undefined] });
    await a.cmds.search();
    const b = setup({ picks: [] });
    await b.cmds.search();
    expect([...a.calls, ...b.calls]).toEqual([]);
  });

  it("the query is trimmed and re-validated", async () => {
    const t = setup({ inputs: ["  notion  "] });
    await t.cmds.search();
    expect(t.calls[0]?.[1]).toEqual({ query: "notion" });
    const bad = setup({ inputs: ["a\nb"] });
    await bad.cmds.search();
    expect(bad.calls).toEqual([]);
  });

  it("registry errors and the air gap are told before the pick and the no-match", async () => {
    const t = setup({
      search: [
        {
          results: [],
          errors: [{ registry: "main", error: `fetch ${SECRET}` }],
          builtinSkippedForAirGap: true,
        },
      ],
    });
    await t.cmds.search();
    expect(t.order).toEqual(["pick", "warn", "info", "info"]);
    expect(t.messages[0]?.[1]).toContain("main");
    expect(t.messages[0]?.[1]).not.toContain(SECRET);
    expect(t.messages[1]?.[1]).toContain("air-gapped");
    expect(t.messages[2]?.[1]).toContain('No extension matches "notion"');
  });

  it("the no-match message clamps the query", async () => {
    const t = setup({ inputs: ["q".repeat(150)], search: [{ results: [], errors: [] }] });
    await t.cmds.search();
    expect(t.messages[0]?.[1]).not.toContain("q".repeat(81));
  });

  it("nothing shows a codicon or an address from a hit", async () => {
    const t = setup({
      picks: ["Your registries", "com.example.notion"],
      search: [{ results: [hit({ name: "$(alert) dana@example.com" })], errors: [] }],
    });
    await t.cmds.search();
    const shown = [
      ...t.pickCalls.flatMap((p) => p.labels),
      ...t.progress,
      ...t.opened.map((o) => o[0]),
    ].join("\n");
    expect(shown).not.toContain("dana@example.com");
    expect(shown).not.toMatch(/(?<!\\)\$\(/);
  });

  it("a client replaced before the choice sends no info", async () => {
    const t = setup({
      search: [
        async () => {
          t.replace();
          return SEARCH;
        },
      ],
    });
    await t.cmds.search();
    expect(t.calls.map((c) => c[0])).toEqual(["search"]);
    expect(t.messages[0]?.[0]).toBe("warn");
  });

  it("a report-only reply is a failure", async () => {
    const t = setup({ info: [{ registry: "main", id: "x", reportUrl: null }], buttons: [] });
    await t.cmds.search();
    expect(t.opened).toEqual([]);
    expect(t.messages[0]?.[0]).toBe("error");
  });

  it("the demo: information, latched, nothing asked next time", async () => {
    const t = setup({ search: [demo()] });
    await t.cmds.search();
    await t.cmds.search();
    expect(t.messages).toEqual([
      ["info", EXTENSIONS_DEMO, []],
      ["info", EXTENSIONS_DEMO, []],
    ]);
    expect(t.calls).toHaveLength(1);
  });

  it("method not found: a warning, latched", async () => {
    const t = setup({ search: [missing()] });
    await t.cmds.search();
    await t.cmds.search();
    expect(t.latch.get(EXTENSIONS_METHOD)).toBe(EXTENSIONS_UNSUPPORTED);
    expect(t.messages.map((m) => m[0])).toEqual(["warn", "warn"]);
  });

  it("a refusal from a replaced client latches nothing", async () => {
    const t = setup({
      search: [
        async () => {
          t.replace();
          throw demo();
        },
      ],
    });
    await t.cmds.search();
    expect(t.latch.get(EXTENSIONS_METHOD)).toBeUndefined();
  });

  it("not connected says so before asking", async () => {
    const t = setup();
    t.disconnect();
    await t.cmds.search();
    expect(t.messages[0]?.[0]).toBe("info");
    expect(t.pickCalls).toEqual([]);
  });

  it("a timeout offers Retry, which searches again", async () => {
    const t = setup({ search: [timeout(), SEARCH], buttons: ["Retry"] });
    await t.cmds.search();
    expect(t.messages[0]?.[1]).toContain("60 seconds");
    expect(t.calls.filter((c) => c[0] === "search")).toHaveLength(2);
    expect(t.opened).toHaveLength(1);
  });

  it("a registry refusal on search or info: its token, no Retry, nothing secret logged", async () => {
    const s = setup({ search: [registryErr("ERR_REGISTRY_FETCH")] });
    await s.cmds.search();
    expect(s.messages[0]).toEqual([
      "error",
      "Nimbus could not search the registries. (ERR_REGISTRY_FETCH)",
      [],
    ]);
    const i = setup({ info: [registryErr("ERR_REGISTRY_NOT_FOUND")] });
    await i.cmds.search();
    expect(i.messages[0]).toEqual([
      "error",
      "Nimbus could not read that extension. (ERR_REGISTRY_NOT_FOUND)",
      [],
    ]);
    expect([...s.logs, ...i.logs].join("\n")).not.toContain("secret-url");
  });

  it("a LAN refusal has no Retry; another failure has", async () => {
    const lan = setup({ search: [new JsonRpcError("refused over the LAN", -32000, undefined)] });
    await lan.cmds.search();
    expect(lan.messages[0]?.[2]).toEqual([]);
    const other = setup({ search: [new Error(`boom ${SECRET}`), SEARCH], buttons: ["Retry"] });
    await other.cmds.search();
    expect(other.messages[0]?.[2]).toEqual(["Retry"]);
    expect(other.messages[0]?.[1]).not.toContain(SECRET);
    expect(other.logs.join("\n")).not.toContain("secret-url");
  });
});

describe("show extension registries", () => {
  it("opens the tab", async () => {
    const t = setup();
    await t.cmds.showRegistries();
    expect(t.opened).toEqual([[REGISTRIES_TITLE, renderRegistries(LIST, NOW)]]);
  });

  it("the demo and a missing method latch under the same key", async () => {
    const d = setup({ list: [demo()] });
    await d.cmds.showRegistries();
    expect(d.messages[0]).toEqual(["info", EXTENSIONS_DEMO, []]);
    expect(d.latch.get(EXTENSIONS_METHOD)).toBe(EXTENSIONS_DEMO);
    const m = setup({ list: [missing()] });
    await m.cmds.showRegistries();
    expect(m.messages[0]).toEqual(["warn", EXTENSIONS_UNSUPPORTED, []]);
  });

  it("a list timeout is not the 60-second message", async () => {
    const t = setup({ list: [new Error("IPC request timed out after 30000ms: registry.list")] });
    await t.cmds.showRegistries();
    expect(t.messages[0]?.[1]).not.toContain("60 seconds");
  });
});
