// The agent-kit hint, the workspace MCP file it reads and the terminal it opens.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { AGENT_KIT_COMMAND } from "../../../src/agent-kit.js";
import { activateWithDeps, readWorkspaceMcpJson } from "../../../src/extension.js";
import { window as stubWindow } from "../vscode-stub.js";
import { cmd, flush, makeFixture, teardown, waitForConnect } from "./activation-fixture.js";

describe("agent-kit hint wiring", () => {
  const REPO = [{ uri: { fsPath: "/repo" } }];

  test("the first connect reads .vscode/mcp.json once and shows the hint", async () => {
    const readMcpJson = vi.fn(async () => ({ kind: "missing" }) as const);
    const f = makeFixture({ workspaceFolders: REPO, readMcpJson });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(readMcpJson).toHaveBeenCalledTimes(1);
      expect(f.infoMessages.some((m) => m.includes(AGENT_KIT_COMMAND))).toBe(true);
    } finally {
      teardown(f);
    }
  });

  test("a second connect does not read it again", async () => {
    const readMcpJson = vi.fn(async () => ({ kind: "missing" }) as const);
    const f = makeFixture({ workspaceFolders: REPO, readMcpJson });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.reconnect")();
      await flush();
      expect(readMcpJson).toHaveBeenCalledTimes(1);
    } finally {
      teardown(f);
    }
  });

  test("untrusted at connect: nothing read until trust is granted, then the check runs", async () => {
    const readMcpJson = vi.fn(async () => ({ kind: "missing" }) as const);
    const f = makeFixture({ workspaceFolders: REPO, readMcpJson, isTrusted: false });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(readMcpJson).not.toHaveBeenCalled();
      f.fireTrustGranted();
      await flush();
      expect(readMcpJson).toHaveBeenCalledTimes(1);
    } finally {
      teardown(f);
    }
  });

  test("Open in Terminal hands the install command to the terminal", async () => {
    const openTerminalWithCommand = vi.fn();
    const f = makeFixture({
      workspaceFolders: REPO,
      readMcpJson: async () => ({ kind: "missing" }),
      openTerminalWithCommand,
      infoMessageClicks: ["Open in Terminal"],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(openTerminalWithCommand).toHaveBeenCalledWith(AGENT_KIT_COMMAND);
    } finally {
      teardown(f);
    }
  });

  test("nimbus.checkAgentKit is registered and reports while disconnected", async () => {
    const f = makeFixture({
      workspaceFolders: REPO,
      readMcpJson: async () => ({ kind: "unreadable" }),
      openClient: async () => {
        throw new Error("no gateway");
      },
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.checkAgentKit")();
      expect(f.infoMessages.some((m) => m.includes("couldn't be parsed"))).toBe(true);
    } finally {
      teardown(f);
    }
  });
});

describe("readWorkspaceMcpJson", () => {
  const withRoot = async (fn: (root: string) => Promise<void>): Promise<void> => {
    const root = mkdtempSync(join(tmpdir(), "nimbus-agent-kit-"));
    try {
      await fn(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  test("no file is missing", async () => {
    await withRoot(async (root) => {
      expect(await readWorkspaceMcpJson(root)).toEqual({ kind: "missing" });
    });
  });

  test("a regular file is its text", async () => {
    await withRoot(async (root) => {
      mkdirSync(join(root, ".vscode"));
      writeFileSync(join(root, ".vscode", "mcp.json"), '{ "servers": {} }');
      expect(await readWorkspaceMcpJson(root)).toEqual({ kind: "text", text: '{ "servers": {} }' });
    });
  });

  test("a file over 64 KB is unreadable", async () => {
    await withRoot(async (root) => {
      mkdirSync(join(root, ".vscode"));
      writeFileSync(join(root, ".vscode", "mcp.json"), " ".repeat(65_537));
      expect(await readWorkspaceMcpJson(root)).toEqual({ kind: "unreadable" });
    });
  });

  test("exactly 64 KB is read", async () => {
    await withRoot(async (root) => {
      mkdirSync(join(root, ".vscode"));
      writeFileSync(join(root, ".vscode", "mcp.json"), " ".repeat(65_536));
      expect((await readWorkspaceMcpJson(root)).kind).toBe("text");
    });
  });

  test("a directory is unreadable", async () => {
    await withRoot(async (root) => {
      mkdirSync(join(root, ".vscode", "mcp.json"), { recursive: true });
      expect(await readWorkspaceMcpJson(root)).toEqual({ kind: "unreadable" });
    });
  });
});

describe("agent-kit terminal", () => {
  test("Open in Terminal opens a Nimbus terminal in folder 0 and types the command without running it", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/repo" } }],
      readMcpJson: async () => ({ kind: "missing" }),
      infoMessageClicks: ["Open in Terminal"],
    });
    delete f.deps.openTerminalWithCommand;
    const before = stubWindow.createdTerminals.length;
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      const t = stubWindow.createdTerminals[before];
      expect(t?.opts).toEqual({ name: "Nimbus", cwd: "/repo" });
      expect(t?.sent).toEqual([[AGENT_KIT_COMMAND, false]]);
      expect(t?.shown).toBe(1);
    } finally {
      teardown(f);
    }
  });
});
