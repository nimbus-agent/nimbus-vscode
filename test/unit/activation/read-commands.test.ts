import { beforeEach, describe, expect, test, vi } from "vitest";

const made = vi.hoisted(() => {
  const factory = () => {
    const calls: string[] = [];
    const commands = new Proxy(
      {},
      {
        get: (_t, name) => () => {
          calls.push(String(name));
        },
      },
    );
    return { calls, create: vi.fn((_deps: unknown) => commands) };
  };
  return {
    standing: factory(),
    schedule: factory(),
    memory: factory(),
    tribal: factory(),
    extensions: factory(),
    sql: factory(),
    compare: factory(),
  };
});
vi.mock("../../../src/standing/commands.js", () => ({
  createStandingCommands: made.standing.create,
}));
vi.mock("../../../src/workflows/schedule-commands.js", () => ({
  createScheduleCommands: made.schedule.create,
}));
vi.mock("../../../src/memory/commands.js", () => ({ createMemoryCommands: made.memory.create }));
vi.mock("../../../src/tribal/commands.js", () => ({ createTribalCommands: made.tribal.create }));
vi.mock("../../../src/extensions/commands.js", () => ({
  createExtensionsCommands: made.extensions.create,
}));
vi.mock("../../../src/sql/commands.js", () => ({ createIndexSqlCommands: made.sql.create }));
vi.mock("../../../src/compare/commands.js", () => ({
  createCompareCommands: made.compare.create,
}));

import { registerReadCommands } from "../../../src/activation/read-commands.js";
import { captured, fakeCore } from "./helpers.js";

function setup(client?: unknown) {
  const f = fakeCore({ client });
  const view = { resolveStandingRule: vi.fn(() => "rule"), refresh: vi.fn() };
  const openDiff = vi.fn(async () => undefined);
  registerReadCommands({
    core: f.core,
    commandUi: {} as never,
    latch: {} as never,
    workflowsView: view as never,
    egressGate: {} as never,
    runWithCancellableProgress: vi.fn() as never,
    openDiff,
  });
  return { ...f, view, openDiff };
}

const editor = (selected: string) => ({
  selection: { isEmpty: selected === "" },
  document: {
    languageId: "sql",
    getText: (range?: unknown) => (range === undefined ? "select 1" : selected),
  },
});

beforeEach(() => vi.clearAllMocks());

describe("read commands", () => {
  test("each command reaches its own feature", async () => {
    const f = setup();
    for (const id of f.ids()) await f.run(id);
    expect(made.standing.calls).toEqual(["showAll", "showOne"]);
    expect(made.schedule.calls).toEqual(["show"]);
    expect(made.memory.calls).toEqual(["show"]);
    expect(made.tribal.calls).toEqual(["show"]);
    expect(made.extensions.calls).toEqual(["search", "showRegistries"]);
    expect(made.sql.calls).toEqual(["run"]);
    expect(made.compare.calls).toEqual(["compare"]);
  });

  test("standing rules resolve and refresh through the Workflows view", () => {
    const f = setup();
    const deps = captured(made.standing.create);
    expect(deps["resolve"]?.("k")).toBe("rule");
    deps["refreshView"]?.();
    expect(f.view.refresh).toHaveBeenCalledTimes(1);
  });

  test("Run Index SQL reads the editor, and says when there is none", () => {
    const f = setup();
    const deps = captured(made.sql.create);
    expect(deps["editorSql"]?.()).toBeUndefined();
    f.window.activeTextEditor = editor("");
    expect(deps["editorSql"]?.()).toEqual({
      languageId: "sql",
      selectionText: "",
      text: "select 1",
    });
    f.window.activeTextEditor = editor("select 2");
    expect(deps["editorSql"]?.()).toMatchObject({ selectionText: "select 2" });
    expect(deps["isTrusted"]?.()).toBe(true);
  });

  test("Compare Agents reads the selection, the picker and the settings", async () => {
    const f = setup({});
    const deps = captured(made.compare.create);
    expect(deps["connected"]?.()).toBe(true);
    expect(deps["agents"]?.()).toEqual(["a", "b"]);
    expect(deps["selection"]?.()).toBeUndefined();
    f.window.activeTextEditor = editor("");
    expect(deps["selection"]?.()).toBeUndefined();
    f.window.activeTextEditor = editor("x");
    expect(deps["selection"]?.()).toBe("x");
    expect(await deps["pickMany"]?.(["a"], "which")).toBeUndefined();
    f.window.showQuickPick.mockResolvedValueOnce(["a"]);
    expect(await deps["pickMany"]?.(["a"], "which")).toEqual(["a"]);
    deps["openSettings"]?.();
    expect(f.commands.executeCommand).toHaveBeenCalledWith(
      "workbench.action.openSettings",
      "nimbus.agents",
    );
    await deps["openDiff"]?.("t", "l", "r");
    expect(f.openDiff).toHaveBeenCalledWith({
      title: "t",
      left: "l",
      right: "r",
      fileName: "answer.md",
    });
    const error = new Error("gone");
    deps["noteTransportFailure"]?.(error);
    expect(f.connection.noteTransportFailure).toHaveBeenCalledWith(error);
  });
});
