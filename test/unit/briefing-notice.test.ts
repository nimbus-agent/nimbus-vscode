import { describe, expect, it } from "vitest";

import { READY, SHOW } from "../../src/briefing/commands.js";
import { run, setup } from "./helpers/briefing-commands-harness.js";
import { configProperties } from "./helpers/manifest.js";

describe("the notice that a briefing is ready", () => {
  it("shows nothing and reads nothing while the setting is off", async () => {
    const t = setup({ notify: () => false });
    await t.cmds.onReady();
    expect(t.messages).toEqual([]);
    expect(t.calls).toEqual([]);
  });

  it("opens the latest briefing on Show", async () => {
    const t = setup({ latest: [{ run: run() }], buttons: [SHOW] });
    await t.cmds.onReady();
    expect(t.messages).toEqual([["info", READY, [SHOW]]]);
    expect(t.calls).toContain("latest");
    expect(t.opened).toHaveLength(1);
  });

  it("reads nothing when dismissed", async () => {
    const t = setup();
    await t.cmds.onReady();
    expect(t.messages).toHaveLength(1);
    expect(t.calls).toEqual([]);
  });

  it("shows one notice at a time, and another once it is settled", async () => {
    const t = setup({ holdInfo: true });
    const first = t.cmds.onReady();
    await t.cmds.onReady();
    expect(t.messages).toHaveLength(1);
    t.releaseInfo();
    await first;
    const second = t.cmds.onReady();
    expect(t.messages).toHaveLength(2);
    t.releaseInfo();
    await second;
  });

  it("notices again after a notice that failed", async () => {
    const t = setup();
    const info = t.deps.info;
    t.deps.info = () => Promise.reject(new Error("no window"));
    await expect(t.cmds.onReady()).rejects.toThrow("no window");
    t.deps.info = info;
    await t.cmds.onReady();
    expect(t.messages).toHaveLength(1);
  });

  it("reads the setting each time a briefing lands", async () => {
    let on = false;
    const t = setup({ notify: () => on });
    await t.cmds.onReady();
    on = true;
    await t.cmds.onReady();
    on = false;
    await t.cmds.onReady();
    expect(t.messages).toHaveLength(1);
  });

  it("is off by default", () => {
    const p = configProperties["nimbus.briefing.notify"];
    expect(p?.type).toBe("boolean");
    expect(p?.default).toBe(false);
    expect(p?.description ?? "").not.toBe("");
  });
});
