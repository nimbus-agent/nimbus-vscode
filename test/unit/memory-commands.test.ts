import type { MemoryListParams, MemoryListResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  MEMORY_FORBIDDEN,
  MEMORY_METHOD,
  MEMORY_TITLE,
  MEMORY_UNAVAILABLE,
  MEMORY_UNSUPPORTED,
  type MemoryClientLike,
} from "../../src/memory/client.js";
import { createMemoryCommands } from "../../src/memory/commands.js";
import { renderMemory } from "../../src/memory/render.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { fakeUi } from "./memory-tribal-fake-ui.js";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const SECRET = "the secret summary";
const RESULT: MemoryListResult = {
  enabled: true,
  retentionDays: 30,
  pendingTurns: 0,
  total: 1,
  memories: [
    {
      id: "mem_0000000000000001",
      sessionId: "s",
      summary: SECRET,
      turnCount: 1,
      startedAt: NOW - 2,
      endedAt: NOW - 1,
      createdAt: NOW,
      embedded: true,
    },
  ],
};
const tokenError = (token: string) =>
  Object.assign(new Error(`${token}: message with ${SECRET}`), {
    code: -32000,
    data: { code: token },
  });
const methodNotFound = () => Object.assign(new Error("Method not found"), { code: -32601 });

function setup(
  answers: Array<MemoryListResult | Error | ((p: unknown) => Promise<MemoryListResult>)> = [RESULT],
  buttons: string[] = [],
) {
  const f = fakeUi({ buttons });
  const calls: unknown[] = [];
  let client: MemoryClientLike | undefined = {
    memoryList: async (p?: MemoryListParams) => {
      calls.push(p);
      const a = answers.shift() ?? RESULT;
      if (a instanceof Error) throw a;
      if (typeof a === "function") return a(p);
      return a;
    },
  };
  const latch = createUnsupportedLatch();
  const cmds = createMemoryCommands({ ...f.ui, client: () => client, latch });
  return { ...f, calls, latch, cmds, setClient: (c: MemoryClientLike | undefined) => (client = c) };
}

describe("show what Nimbus remembers", () => {
  it("one page of 500 into the tab", async () => {
    const t = setup();
    await t.cmds.show();
    expect(t.calls).toEqual([{ limit: 500 }]);
    expect(t.opened).toEqual([[MEMORY_TITLE, renderMemory(RESULT, NOW)]]);
  });

  it("not connected says so", async () => {
    const t = setup();
    t.setClient(undefined);
    await t.cmds.show();
    expect(t.messages[0]?.[0]).toBe("info");
    expect(t.calls).toEqual([]);
  });

  it("unavailable is information, latched, and stays information", async () => {
    const t = setup([tokenError("ERR_MEMORY_UNAVAILABLE")]);
    await t.cmds.show();
    await t.cmds.show();
    expect(t.messages).toEqual([
      ["info", MEMORY_UNAVAILABLE, []],
      ["info", MEMORY_UNAVAILABLE, []],
    ]);
    expect(t.calls).toHaveLength(1);
  });

  it("forbidden and unsupported are warnings, latched, without Retry", async () => {
    const f = setup([tokenError("ERR_MEMORY_FORBIDDEN_CLIENT")]);
    await f.cmds.show();
    await f.cmds.show();
    expect(f.messages).toEqual([
      ["warn", MEMORY_FORBIDDEN, []],
      ["warn", MEMORY_FORBIDDEN, []],
    ]);
    const u = setup([methodNotFound()]);
    await u.cmds.show();
    expect(u.latch.get(MEMORY_METHOD)).toBe(MEMORY_UNSUPPORTED);
    expect(u.messages[0]).toEqual(["warn", MEMORY_UNSUPPORTED, []]);
  });

  it("a refusal from a replaced client latches nothing", async () => {
    for (const e of [
      methodNotFound(),
      tokenError("ERR_MEMORY_UNAVAILABLE"),
      tokenError("ERR_MEMORY_FORBIDDEN_CLIENT"),
    ]) {
      const t = setup([
        async () => {
          t.setClient({ memoryList: async () => RESULT });
          throw e;
        },
      ]);
      await t.cmds.show();
      expect(t.latch.get(MEMORY_METHOD)).toBeUndefined();
      expect(t.opened).toEqual([]);
    }
  });

  it("another failure offers Retry, and logs no message text", async () => {
    const t = setup([new Error(`boom ${SECRET}`)], ["Retry"]);
    await t.cmds.show();
    expect(t.messages[0]?.[0]).toBe("error");
    expect(t.messages[0]?.[2]).toEqual(["Retry"]);
    expect(t.calls).toHaveLength(2);
    expect(t.opened).toHaveLength(1);
    expect(t.logs.join("\n")).not.toContain(SECRET);
    expect(t.logs.join("\n")).not.toContain("boom");
  });
  it("a missing method is logged as -32601", async () => {
    const t = setup([methodNotFound()]);
    await t.cmds.show();
    expect(t.logs.join("\n")).toContain("-32601");
  });
});
