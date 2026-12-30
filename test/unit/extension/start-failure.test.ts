// An automatic start that fails: what the status bar shows, what the user is told and how often.

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AutoStartResult } from "../../../src/connection/auto-start.js";
import { activateWithDeps } from "../../../src/extension.js";
import { type Captured, cmd, makeFixture, teardown } from "./activation-fixture.js";
import { type ClientLike, makeFakeClient } from "./fake-gateway-client.js";

const NOT_FOUND: AutoStartResult = { kind: "spawn-error", message: "spawn nimbus ENOENT" };
const TIMED_OUT: AutoStartResult = { kind: "timeout", socketPath: "/tmp/nimbus.sock" };
const NOT_INSTALLED = "Nimbus is not installed, or the nimbus command is not on your PATH.";

describe("an automatic start that fails", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A Gateway that is there only while `up` is true, and a starter that answers `result`. */
  function start(result: AutoStartResult) {
    const world = { up: false, result };
    const spawn = vi.fn(async () => world.result);
    const openClient = async (): Promise<ClientLike> => {
      if (!world.up) throw new Error("ECONNREFUSED");
      return await makeFakeClient()();
    };
    const f = makeFixture({ cfg: { autoStartGateway: true }, openClient, autoStarter: { spawn } });
    activateWithDeps(f.ctx, f.deps);
    return { f, spawn, world };
  }
  const status = (f: Captured): string => f.statusItem.text;

  test.each([
    ["a command that is not found", NOT_FOUND, NOT_INSTALLED, "not found on your PATH"],
    [
      "a start nobody answers",
      TIMED_OUT,
      "Timed out waiting for Nimbus Gateway socket at /tmp/nimbus.sock.",
      "/tmp/nimbus.sock",
    ],
  ])(
    "%s is shown without a spinner, and said once however often it is retried",
    async (_what, result, message, reason) => {
      const { f, spawn } = start(result);
      await vi.advanceTimersByTimeAsync(100);
      expect(status(f)).toContain("Gateway did not start");
      expect(f.statusItem.tooltip).toContain(reason);
      expect(f.statusItem.command).toBe("nimbus.startGateway");

      // Connecting is tried every 3 s, starting only every 30 s, and the spinner never comes back.
      for (let s = 0; s < 27; s += 3) {
        await vi.advanceTimersByTimeAsync(3_000);
        expect(status(f)).not.toContain("spin");
      }
      expect(spawn).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(spawn.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(spawn.mock.calls.length).toBeLessThanOrEqual(3);
      expect(f.errorMessages).toEqual([message]);
      teardown(f);
    },
  );

  test("a later connection clears it, and the next failure is said again", async () => {
    const { f, world } = start(NOT_FOUND);
    await vi.advanceTimersByTimeAsync(100);
    expect(f.errorMessages).toHaveLength(1);

    world.up = true;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(status(f)).not.toContain("did not start");
    expect(f.statusItem.command).toBe("nimbus.quickActions");

    world.up = false;
    await cmd(f, "nimbus.reconnect")();
    await vi.advanceTimersByTimeAsync(100);
    expect(status(f)).toContain("Gateway did not start");
    expect(f.errorMessages).toEqual([NOT_INSTALLED, NOT_INSTALLED]);
    teardown(f);
  });

  test("a Gateway that came up while the start was still waiting is no failure", async () => {
    const world = { up: false };
    let answer: (r: AutoStartResult) => void = () => undefined;
    const f = makeFixture({
      cfg: { autoStartGateway: true },
      openClient: async () => {
        if (!world.up) throw new Error("ECONNREFUSED");
        return await makeFakeClient()();
      },
      autoStarter: {
        spawn: () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      },
    });
    activateWithDeps(f.ctx, f.deps);
    await vi.advanceTimersByTimeAsync(100);
    world.up = true;
    await vi.advanceTimersByTimeAsync(3_000);
    answer(TIMED_OUT);
    await vi.advanceTimersByTimeAsync(100);
    expect(f.errorMessages).toEqual([]);
    expect(status(f)).not.toContain("did not start");
    teardown(f);
  });
});

describe("changing nimbus.socketPath while connected", () => {
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const change = (f: Captured, key: string): void => {
    for (const h of f.configChangeHandlers) {
      h({ affectsConfiguration: (s) => s === "nimbus" || s === key });
    }
  };

  test("moves the window to the new Gateway and leaves no connection behind", async () => {
    const dialled: string[] = [];
    const closed: string[] = [];
    const f = makeFixture({ cfg: { socketPath: "/old.sock" } });
    f.deps.openClient = async (socketPath) => {
      dialled.push(socketPath);
      const client = await makeFakeClient()();
      return Object.assign(client, { close: async () => void closed.push(socketPath) });
    };
    activateWithDeps(f.ctx, f.deps);
    await settle();
    expect(dialled).toEqual(["/old.sock"]);

    change(f, "nimbus.logLevel");
    await settle();
    expect(dialled).toEqual(["/old.sock"]);

    f.cfgValues["socketPath"] = "/new.sock";
    change(f, "nimbus.socketPath");
    await settle();
    expect(dialled).toEqual(["/old.sock", "/new.sock"]);
    expect(closed).toEqual(["/old.sock"]);
    expect(f.outputAppendLines.join("\n")).toContain("connected to Gateway at /new.sock");
    teardown(f);
  });

  test("a discovery that fails after the change is logged, not thrown", async () => {
    let broken = false;
    const f = makeFixture({
      discoverSocket: async () => {
        if (broken) throw new Error("no gateway.json");
        return { socketPath: "/found.sock", source: "default" };
      },
    });
    activateWithDeps(f.ctx, f.deps);
    await settle();
    broken = true;
    change(f, "nimbus.socketPath");
    await settle();
    expect(f.outputAppendLines.join("\n")).toContain(
      "Reconnect after a socketPath change failed: no gateway.json",
    );
    teardown(f);
  });
});
