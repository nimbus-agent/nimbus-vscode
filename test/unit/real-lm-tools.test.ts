import { beforeEach, describe, expect, test, vi } from "vitest";

interface RegisteredTool {
  invoke(options: { input: unknown }): Promise<{ content: Array<{ value: string }> }>;
  prepareInvocation?(options: { input: unknown }): unknown;
}

const registered = vi.hoisted(() => ({
  tools: new Map<string, RegisteredTool>(),
  disposed: [] as string[],
}));

vi.mock("vscode", () => ({
  LanguageModelTextPart: class {
    constructor(public value: string) {}
  },
  LanguageModelToolResult: class {
    constructor(public content: unknown[]) {}
  },
  lm: {
    registerTool: (name: string, tool: RegisteredTool) => {
      registered.tools.set(name, tool);
      return { dispose: () => registered.disposed.push(name) };
    },
  },
}));

const handlers = vi.hoisted(() => ({
  search: vi.fn(async (_deps: unknown, _input: unknown) => "search-result"),
  ask: vi.fn(async (_deps: unknown, _input: unknown) => "ask-result"),
  confirm: vi.fn((_deps: unknown, _input: unknown): unknown => undefined),
}));

vi.mock("../../src/lm-tools/lm-tools.js", () => ({
  runNimbusSearchTool: handlers.search,
  runNimbusAskTool: handlers.ask,
  buildAskConfirmation: handlers.confirm,
}));

import type { LmToolsDeps } from "../../src/lm-tools/lm-tools.js";
import { registerNimbusLmTools } from "../../src/lm-tools/real-lm-tools.js";

const deps = {} as unknown as LmToolsDeps;

function tool(name: string): RegisteredTool {
  const t = registered.tools.get(name);
  if (t === undefined) throw new Error(`tool ${name} not registered`);
  return t;
}

describe("registerNimbusLmTools", () => {
  beforeEach(() => {
    registered.tools.clear();
    registered.disposed.length = 0;
    vi.clearAllMocks();
  });

  test("registers nimbus_search and nimbus_ask, wrapping each answer as a text part", async () => {
    registerNimbusLmTools({ deps });
    expect([...registered.tools.keys()].sort()).toEqual(["nimbus_ask", "nimbus_search"]);

    const search = await tool("nimbus_search").invoke({ input: { query: "q" } });
    expect(handlers.search).toHaveBeenCalledWith(deps, { query: "q" });
    expect(search.content.map((p) => p.value)).toEqual(["search-result"]);

    const ask = await tool("nimbus_ask").invoke({ input: { prompt: "p" } });
    expect(handlers.ask).toHaveBeenCalledWith(deps, { prompt: "p" });
    expect(ask.content.map((p) => p.value)).toEqual(["ask-result"]);
  });

  test("prepareInvocation carries the confirmation card when the renderer built one", () => {
    registerNimbusLmTools({ deps });
    const card = { title: "t", message: "m" };
    handlers.confirm.mockReturnValueOnce(card);
    expect(tool("nimbus_ask").prepareInvocation?.({ input: {} })).toEqual({
      invocationMessage: "Asking Nimbus…",
      confirmationMessages: card,
    });
  });

  test("prepareInvocation omits the card when there is nothing to confirm", () => {
    registerNimbusLmTools({ deps });
    expect(tool("nimbus_ask").prepareInvocation?.({ input: {} })).toEqual({
      invocationMessage: "Asking Nimbus…",
    });
  });

  test("dispose releases both registrations", () => {
    registerNimbusLmTools({ deps }).dispose();
    expect([...registered.disposed].sort()).toEqual(["nimbus_ask", "nimbus_search"]);
  });
});
