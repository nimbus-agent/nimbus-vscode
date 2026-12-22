// The on-call chip and its commands.

import { describe, expect, test, vi } from "vitest";
import { activateWithDeps } from "../../../src/extension.js";
import { cmd, flush, makeFixture, teardown, waitForConnect } from "./activation-fixture.js";
import { type ClientLike, connectsOnce, makeFakeClient } from "./fake-gateway-client.js";

describe("the on-call chip and its commands", () => {
  const nowResult = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    status: "ok",
    asOfMs: Date.now(),
    query: null,
    resolvedVia: null,
    youAreOnCall: true,
    sources: [],
    shifts: [],
    next: [],
    known: [],
    gaps: [],
    ...over,
  });
  const oncallClient = (oncallNow: ReturnType<typeof vi.fn>, extra: Record<string, unknown> = {}) =>
    makeFakeClient({ oncallNow, ...extra } as unknown as Partial<ClientLike>);

  test("on connect the chip is created at (2, 97) and reads once", async () => {
    const oncallNow = vi.fn(async () => nowResult());
    const f = makeFixture({ openClient: oncallClient(oncallNow) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(f.statusBarCreated).toContainEqual({ alignment: 2, priority: 97 });
      expect(oncallNow).toHaveBeenCalledTimes(1);
      expect(oncallNow).toHaveBeenCalledWith();
      expect(f.oncallStatusItem.text).toBe("$(bell) On call");
      expect(f.oncallStatusItem.command).toBe("nimbus.showOncallHandoff");
    } finally {
      teardown(f);
    }
  });

  test("a -32601 latched on one connection does not stop the chip on the next", async () => {
    let call = 0;
    const oncallNow = vi.fn(async () => {
      call += 1;
      if (call === 1) throw Object.assign(new Error("Method not found"), { code: -32601 });
      return nowResult();
    });
    const f = makeFixture({ openClient: oncallClient(oncallNow) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      expect(f.oncallStatusItem.text).toBe("");
      await cmd(f, "nimbus.reconnect")();
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(2);
      expect(f.oncallStatusItem.text).toBe("$(bell) On call");
    } finally {
      teardown(f);
    }
  });

  test("a non-connected state hides the chip and forgets the read", async () => {
    const oncallNow = vi.fn(async () => nowResult());
    const f = makeFixture({ openClient: connectsOnce(oncallClient(oncallNow)) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      const hide = vi.fn();
      f.oncallStatusItem.hide = hide;
      await cmd(f, "nimbus.reconnect")(); // the re-dial fails: disconnected
      await flush();
      expect(hide).toHaveBeenCalled();
      // The read is gone with the connection: the command reads nothing stale.
      await cmd(f, "nimbus.showOncallNow")();
      expect(f.infoMessages).toContain("Nimbus: not connected to the Gateway.");
      expect(oncallNow).toHaveBeenCalledTimes(1);
    } finally {
      teardown(f);
    }
  });

  test("a focus event re-reads only when the last read is over 60 s old", async () => {
    const oncallNow = vi.fn(async () => nowResult());
    const f = makeFixture({ openClient: oncallClient(oncallNow) });
    const realNow = Date.now();
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      f.fireWindowState({ focused: true });
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      vi.spyOn(Date, "now").mockReturnValue(realNow + 61_000);
      f.fireWindowState({ focused: false });
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      f.fireWindowState({ focused: true });
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
      teardown(f);
    }
  });

  test("a connector-config change re-reads", async () => {
    const oncallNow = vi.fn(async () => nowResult());
    const listeners: Array<() => void> = [];
    const f = makeFixture({
      openClient: oncallClient(oncallNow, {
        subscribeConnectorConfigChanged: (l: () => void) => {
          listeners.push(l);
          return { dispose: () => undefined };
        },
      }),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      for (const l of listeners) l();
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(2);
    } finally {
      teardown(f);
    }
  });

  test("a nimbus.oncall setting change reaches the chip; other changes do not", async () => {
    const oncallNow = vi.fn(async () => nowResult());
    const f = makeFixture({ openClient: oncallClient(oncallNow) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      const hide = vi.fn();
      f.oncallStatusItem.hide = hide;
      for (const h of f.configChangeHandlers)
        h({ affectsConfiguration: (s) => s === "nimbus.agents" });
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      expect(hide).not.toHaveBeenCalled();
      f.cfgValues["oncall.showStatusBarItem"] = false;
      for (const h of f.configChangeHandlers)
        h({ affectsConfiguration: (s) => s === "nimbus.oncall" });
      await flush();
      expect(hide).toHaveBeenCalled();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      f.cfgValues["oncall.showStatusBarItem"] = true;
      for (const h of f.configChangeHandlers)
        h({ affectsConfiguration: (s) => s === "nimbus.oncall" });
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(2);
    } finally {
      teardown(f);
    }
  });

  test("the three on-call commands are registered", async () => {
    const f = makeFixture({});
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      for (const id of [
        "nimbus.showOncallNow",
        "nimbus.showOncallHandoff",
        "nimbus.showOncallHandoffFor",
      ]) {
        expect(f.commandHandlers.has(id), id).toBe(true);
      }
    } finally {
      teardown(f);
    }
  });

  test("Show Who Is On Call opens the tab through the extension's opener", async () => {
    const oncallNow = vi.fn(async () => nowResult());
    const f = makeFixture({ openClient: oncallClient(oncallNow) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      await cmd(f, "nimbus.showOncallNow")();
      expect(oncallNow).toHaveBeenCalledTimes(2);
      expect(f.openedDocs.map((d) => d.title)).toContain("On call now.md");
    } finally {
      teardown(f);
    }
  });

  test("Show On-call Handoff reaches the client and latches a Gateway without it", async () => {
    const oncallHandoff = vi.fn(async () => {
      throw Object.assign(new Error("Method not found"), { code: -32601 });
    });
    const f = makeFixture({
      openClient: oncallClient(
        vi.fn(async () => nowResult()),
        { oncallHandoff },
      ),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      await cmd(f, "nimbus.showOncallHandoff")();
      expect(oncallHandoff).toHaveBeenCalledTimes(1);
      expect(f.warnMessages.some((m) => m.includes("no on-call handoff"))).toBe(true);
    } finally {
      teardown(f);
    }
  });
});
