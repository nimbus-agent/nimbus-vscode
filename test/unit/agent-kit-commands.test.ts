import { describe, expect, test, vi } from "vitest";

import { AGENT_KIT_COMMAND } from "../../src/agent-kit.js";
import {
  type AgentKitDeps,
  createAgentKit,
  HINT_DISMISSED_KEY,
  type McpJsonRead,
} from "../../src/agent-kit-commands.js";
import type { MementoLike } from "../../src/vscode-shim.js";

class FakeMemento implements MementoLike {
  readonly store = new Map<string, unknown>();
  get<T>(key: string, defaultValue?: T): T | undefined {
    return (this.store.get(key) as T | undefined) ?? defaultValue;
  }
  async update(key: string, value: unknown): Promise<void> {
    this.store.set(key, value);
  }
}

const OK_JSON = JSON.stringify({
  servers: {
    nimbus: {
      type: "stdio",
      command: "nimbus",
      args: ["mcp-server", "--stdio", "--agent", "vscode"],
    },
  },
});
const DRIFTED_JSON = JSON.stringify({ servers: { nimbus: { command: "nimbus", args: [] } } });

interface Shown {
  message: string;
  items: string[];
}

function makeKit(
  opts: {
    read?: McpJsonRead;
    folder?: { name: string; multiRoot: boolean } | undefined;
    trusted?: boolean;
    connected?: boolean;
    click?: string | undefined;
  } = {},
) {
  const shown: Shown[] = [];
  const workspaceState = new FakeMemento();
  const globalState = new FakeMemento();
  const readMcpJson = vi.fn(async (): Promise<McpJsonRead> => opts.read ?? { kind: "missing" });
  const openTerminalWithCommand = vi.fn((_cmd: string) => undefined);
  let trusted = opts.trusted ?? true;
  let connected = opts.connected ?? true;
  const deps: AgentKitDeps = {
    window: {
      showInformationMessage: async (message: string, _opts: unknown, ...items: string[]) => {
        shown.push({ message, items });
        return opts.click;
      },
    },
    readMcpJson,
    folder: () => ("folder" in opts ? opts.folder : { name: "repo", multiRoot: false }),
    isTrusted: () => trusted,
    isConnected: () => connected,
    workspaceState,
    globalState,
    openTerminalWithCommand,
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  };
  return {
    kit: createAgentKit(deps),
    shown,
    workspaceState,
    globalState,
    readMcpJson,
    openTerminalWithCommand,
    setTrusted: (v: boolean) => {
      trusted = v;
    },
    setConnected: (v: boolean) => {
      connected = v;
    },
  };
}

const HINT_BUTTONS = ["Open in Terminal", "Not for This Workspace", "Never"];

describe("agent-kit hint", () => {
  test("an absent entry shows the hint with all three buttons", async () => {
    const k = makeKit();
    await k.kit.maybeHint();
    expect(k.shown).toHaveLength(1);
    expect(k.shown[0]?.message).toContain(AGENT_KIT_COMMAND);
    expect(k.shown[0]?.message).toContain("isn't set up");
    expect(k.shown[0]?.items).toEqual(HINT_BUTTONS);
  });

  test("a drifted entry shows the hint", async () => {
    const k = makeKit({ read: { kind: "text", text: DRIFTED_JSON } });
    await k.kit.maybeHint();
    expect(k.shown[0]?.message).toContain("differs from");
    expect(k.shown[0]?.items).toEqual(HINT_BUTTONS);
  });

  test("shows once per session and reads the file once", async () => {
    const k = makeKit();
    await k.kit.maybeHint();
    await k.kit.maybeHint();
    expect(k.shown).toHaveLength(1);
    expect(k.readMcpJson).toHaveBeenCalledTimes(1);
  });

  test("not shown, and the file not read, when untrusted", async () => {
    const k = makeKit({ trusted: false });
    await k.kit.maybeHint();
    expect(k.shown).toEqual([]);
    expect(k.readMcpJson).not.toHaveBeenCalled();
  });

  test("an untrusted attempt does not use up the session's hint", async () => {
    const k = makeKit({ trusted: false });
    await k.kit.maybeHint();
    k.setTrusted(true);
    await k.kit.maybeHint();
    expect(k.shown).toHaveLength(1);
  });

  test("a disconnected attempt does not use up the session's hint", async () => {
    const k = makeKit({ connected: false });
    await k.kit.maybeHint();
    expect(k.readMcpJson).not.toHaveBeenCalled();
    k.setConnected(true);
    await k.kit.maybeHint();
    expect(k.shown).toHaveLength(1);
  });

  test("not shown with no folder open", async () => {
    const k = makeKit({ folder: undefined });
    await k.kit.maybeHint();
    expect(k.shown).toEqual([]);
    expect(k.readMcpJson).not.toHaveBeenCalled();
  });

  test.each(["workspaceState", "globalState"] as const)(
    "not shown when the flag is set in %s",
    async (where) => {
      const k = makeKit();
      await k[where].update(HINT_DISMISSED_KEY, true);
      await k.kit.maybeHint();
      expect(k.shown).toEqual([]);
      expect(k.readMcpJson).not.toHaveBeenCalled();
    },
  );

  test.each<[string, McpJsonRead]>([
    ["ok", { kind: "text", text: OK_JSON }],
    ["unreadable (reader)", { kind: "unreadable" }],
    ["unreadable (parse)", { kind: "text", text: "{ not json" }],
  ])("not shown when the state is %s", async (_name, read) => {
    const k = makeKit({ read });
    await k.kit.maybeHint();
    expect(k.shown).toEqual([]);
  });

  test("Never writes globalState only", async () => {
    const k = makeKit({ click: "Never" });
    await k.kit.maybeHint();
    expect(k.globalState.store.get(HINT_DISMISSED_KEY)).toBe(true);
    expect(k.workspaceState.store.has(HINT_DISMISSED_KEY)).toBe(false);
  });

  test("Not for This Workspace writes workspaceState only", async () => {
    const k = makeKit({ click: "Not for This Workspace" });
    await k.kit.maybeHint();
    expect(k.workspaceState.store.get(HINT_DISMISSED_KEY)).toBe(true);
    expect(k.globalState.store.has(HINT_DISMISSED_KEY)).toBe(false);
  });

  test("dismissing the message any other way stores nothing", async () => {
    const k = makeKit({ click: undefined });
    await k.kit.maybeHint();
    expect(k.workspaceState.store.size + k.globalState.store.size).toBe(0);
    expect(k.openTerminalWithCommand).not.toHaveBeenCalled();
  });

  test("Open in Terminal types the install command", async () => {
    const k = makeKit({ click: "Open in Terminal" });
    await k.kit.maybeHint();
    expect(k.openTerminalWithCommand).toHaveBeenCalledWith(AGENT_KIT_COMMAND);
    expect(k.workspaceState.store.size + k.globalState.store.size).toBe(0);
  });

  test("multi-root names folder 0", async () => {
    const k = makeKit({ folder: { name: "api", multiRoot: true } });
    await k.kit.maybeHint();
    expect(k.shown[0]?.message).toContain("(checked: api)");
  });

  test("single-root does not name the folder", async () => {
    const k = makeKit();
    await k.kit.maybeHint();
    expect(k.shown[0]?.message).not.toContain("(checked:");
  });
});

describe("Check Agent Kit", () => {
  test("reports ok with no buttons, whatever the flags", async () => {
    const k = makeKit({ read: { kind: "text", text: OK_JSON } });
    await k.globalState.update(HINT_DISMISSED_KEY, true);
    await k.kit.check();
    expect(k.shown).toEqual([
      { message: expect.stringContaining("Nimbus is set up") as string, items: [] },
    ]);
  });

  test("reports unreadable with no buttons", async () => {
    const k = makeKit({ read: { kind: "unreadable" } });
    await k.kit.check();
    expect(k.shown[0]?.message).toContain("couldn't be parsed");
    expect(k.shown[0]?.items).toEqual([]);
  });

  test("absent, trusted: only Open in Terminal, and it types the command", async () => {
    const k = makeKit({ click: "Open in Terminal" });
    await k.kit.check();
    expect(k.shown[0]?.items).toEqual(["Open in Terminal"]);
    expect(k.openTerminalWithCommand).toHaveBeenCalledWith(AGENT_KIT_COMMAND);
  });

  test("drifted, trusted: only Open in Terminal", async () => {
    const k = makeKit({ read: { kind: "text", text: DRIFTED_JSON } });
    await k.kit.check();
    expect(k.shown[0]?.items).toEqual(["Open in Terminal"]);
  });

  test("untrusted: no terminal button, and the restricted suffix", async () => {
    const k = makeKit({ trusted: false });
    await k.kit.check();
    expect(k.shown[0]?.items).toEqual([]);
    expect(k.shown[0]?.message).toContain("Setting it up is off in Restricted Mode.");
  });

  test("runs while disconnected and repeats on each call", async () => {
    const k = makeKit({ connected: false });
    await k.kit.check();
    await k.kit.check();
    expect(k.shown).toHaveLength(2);
    expect(k.readMcpJson).toHaveBeenCalledTimes(2);
  });

  test("no folder: Open a folder first.", async () => {
    const k = makeKit({ folder: undefined });
    await k.kit.check();
    expect(k.shown).toEqual([{ message: "Open a folder first.", items: [] }]);
    expect(k.readMcpJson).not.toHaveBeenCalled();
  });

  test("multi-root names folder 0", async () => {
    const k = makeKit({ folder: { name: "api", multiRoot: true } });
    await k.kit.check();
    expect(k.shown[0]?.message).toContain("(checked: api)");
  });
});
