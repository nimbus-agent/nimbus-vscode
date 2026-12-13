import { describe, expect, it } from "vitest";
import {
  AGENT_KIT_COMMAND,
  agentKitMessage,
  agentKitState,
  stripJsonc,
} from "../../src/agent-kit.js";

const entry = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    servers: {
      nimbus: {
        type: "stdio",
        command: "nimbus",
        args: ["mcp-server", "--stdio", "--agent", "vscode"],
        ...over,
      },
    },
  });

describe("stripJsonc", () => {
  it("removes comments and trailing commas but keeps strings intact", () => {
    const out = stripJsonc('{"a":"//x",/*c*/"b":1,}');
    expect(JSON.parse(out)).toEqual({ a: "//x", b: 1 });
  });

  it("removes line comments and trailing commas in arrays", () => {
    const out = stripJsonc('{\n // hi\n "a": [1, 2,\n ], // tail\n}');
    expect(JSON.parse(out)).toEqual({ a: [1, 2] });
  });

  it("keeps an escaped quote inside a string", () => {
    expect(JSON.parse(stripJsonc('{"a":"x\\"//y"}'))).toEqual({ a: 'x"//y' });
  });
});

describe("agentKitState", () => {
  it("is absent with no file or no nimbus entry", () => {
    expect(agentKitState(undefined)).toBe("absent");
    expect(agentKitState('{"servers":{}}')).toBe("absent");
    expect(agentKitState("{}")).toBe("absent");
  });

  it("is ok for the CLI's exact output", () => {
    expect(agentKitState(entry())).toBe("ok");
  });

  it("is ok for a Windows path to nimbus.exe, any case", () => {
    expect(agentKitState(entry({ command: "C:\\tools\\NIMBUS.EXE" }))).toBe("ok");
    expect(agentKitState(entry({ command: "/usr/local/bin/nimbus" }))).toBe("ok");
  });

  it("is ok without a type, drifted with a wrong one", () => {
    const { type: _t, ...rest } = JSON.parse(entry()).servers.nimbus;
    expect(agentKitState(JSON.stringify({ servers: { nimbus: rest } }))).toBe("ok");
    expect(agentKitState(entry({ type: "sse" }))).toBe("drifted");
  });

  it("is drifted when args differ or the command is another program", () => {
    expect(agentKitState(entry({ args: ["mcp-server", "--stdio"] }))).toBe("drifted");
    expect(agentKitState(entry({ command: "other" }))).toBe("drifted");
  });

  it("is drifted when nimbus is not an object", () => {
    expect(agentKitState('{"servers":{"nimbus":5}}')).toBe("drifted");
  });

  it("is absent for empty or whitespace-only text", () => {
    expect(agentKitState("")).toBe("absent");
    expect(agentKitState(" \n\t ")).toBe("absent");
  });

  it("is unreadable for broken shapes and non-JSON", () => {
    expect(agentKitState("[]")).toBe("unreadable");
    expect(agentKitState('{"servers":3}')).toBe("unreadable");
    expect(agentKitState("{")).toBe("unreadable");
  });

  it("reads JSONC with comments and a trailing comma", () => {
    const text = `{
  // the Nimbus entry
  "servers": {
    "nimbus": {
      "type": "stdio", /* inline */
      "command": "nimbus",
      "args": ["mcp-server", "--stdio", "--agent", "vscode",],
    },
  },
}`;
    expect(agentKitState(text)).toBe("ok");
  });
});

describe("agentKitMessage", () => {
  it("uses the one command string", () => {
    expect(AGENT_KIT_COMMAND).toBe("nimbus agent install vscode --scope project");
  });

  it("absent names the command in plain quotes", () => {
    const m = agentKitMessage("absent", { restricted: false });
    expect(m).toContain('"nimbus agent install vscode --scope project" adds it');
    expect(m).not.toContain("Restricted Mode");
  });

  it("drifted mentions --scope project", () => {
    expect(agentKitMessage("drifted", { restricted: false })).toContain("--scope project");
  });

  it("appends the folder name", () => {
    expect(agentKitMessage("absent", { folderName: "api", restricted: false })).toContain(
      "(checked: api)",
    );
  });

  it("appends the Restricted Mode note only for absent and drifted", () => {
    const note = " Setting it up is off in Restricted Mode.";
    expect(agentKitMessage("absent", { restricted: true })).toContain(note);
    expect(agentKitMessage("drifted", { restricted: true })).toContain(note);
    expect(agentKitMessage("ok", { restricted: true })).not.toContain("Restricted Mode");
    expect(agentKitMessage("unreadable", { restricted: true })).not.toContain("Restricted Mode");
  });

  it("covers ok and unreadable", () => {
    expect(agentKitMessage("ok", { restricted: false })).toContain("nimbus agent status");
    expect(agentKitMessage("unreadable", { restricted: false })).toContain(".vscode/mcp.json");
  });
});
