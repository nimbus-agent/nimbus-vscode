import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, test, vi } from "vitest";

const reads = vi.hoisted(() => ({ showShares: vi.fn(), showInbox: vi.fn(), verify: vi.fn() }));
const createShareCommands = vi.hoisted(() => vi.fn(() => reads));
const share = vi.hoisted(() => ({ shareSession: vi.fn() }));
const createShareCreateCommands = vi.hoisted(() => vi.fn(() => share));
vi.mock("../../../src/share/commands.js", () => ({ createShareCommands }));
vi.mock("../../../src/share/create-commands.js", () => ({ createShareCreateCommands }));

import { registerShareCommands } from "../../../src/activation/share-commands.js";
import { captured, fakeCore } from "./helpers.js";

function setup(folders?: string[]) {
  const f = fakeCore(folders === undefined ? {} : { folders });
  const editor = {
    showSaveDialog: vi.fn(async () => undefined),
    fileUri: vi.fn((path: string) => ({ path })),
  };
  registerShareCommands({
    core: f.core,
    commandUi: {} as never,
    latch: {} as never,
    versionGate: {} as never,
    editor: editor as never,
  });
  return { ...f, editor };
}

beforeEach(() => vi.clearAllMocks());

describe("share commands", () => {
  test("the three reads and Share a Session reach their features", async () => {
    const f = setup();
    await f.run("nimbus.showShares");
    await f.run("nimbus.showShareInbox");
    await f.run("nimbus.verifyShareFile", "a");
    await f.run("nimbus.shareSession", "s");
    expect(reads.showShares).toHaveBeenCalledTimes(1);
    expect(reads.showInbox).toHaveBeenCalledTimes(1);
    expect(reads.verify).toHaveBeenCalledWith("a");
    expect(share.shareSession).toHaveBeenCalledWith("s");
    expect(captured(createShareCommands)["fileFromArg"]?.(undefined)).toBeUndefined();
    await expect(
      captured(createShareCommands)["readFile"]?.(fileURLToPath(import.meta.url), 1_000_000),
    ).resolves.toBeDefined();
  });

  test("the save dialog offers the format being written", async () => {
    const f = setup();
    const deps = captured(createShareCreateCommands);
    await deps["saveDialog"]?.({ defaultPath: "/a.yaml", yaml: true });
    await deps["saveDialog"]?.({ defaultPath: "/a.json", yaml: false });
    expect(f.editor.showSaveDialog.mock.calls).toEqual([
      ["/a.yaml", { YAML: ["yaml", "yml"] }],
      ["/a.json", { JSON: ["json"] }],
    ]);
  });

  test("the default folder is the workspace's, else home", () => {
    setup(["/repo"]);
    expect(captured(createShareCreateCommands)["defaultFolder"]?.()).toBe("/repo");
    setup();
    expect(captured(createShareCreateCommands)["defaultFolder"]?.()).toBe(homedir());
  });

  test("confirm, prompt, reveal, progress and the file check go to the editor", async () => {
    const f = setup();
    const deps = captured(createShareCreateCommands);
    deps["confirm"]?.("Share?", "preview", "Yes");
    deps["prompt"]?.("Saved", "Open");
    expect(f.window.showWarningMessage.mock.calls).toEqual([
      ["Share?", { modal: true, detail: "preview" }, "Yes"],
      ["Saved", {}, "Open"],
    ]);
    deps["reveal"]?.("/a.json");
    expect(f.commands.executeCommand).toHaveBeenCalledWith("revealFileInOS", { path: "/a.json" });
    deps["showShares"]?.();
    expect(reads.showShares).toHaveBeenCalled();
    await expect(deps["pickSession"]?.([])).resolves.toBeUndefined();
    await deps["progress"]?.("Sharing", async (report: (m: string) => void) => report("signing"));
    expect(f.progress.report).toHaveBeenCalledWith({ message: "signing" });
    expect(await deps["fileExists"]?.(fileURLToPath(import.meta.url))).toBe(true);
    expect(await deps["fileExists"]?.("/no/such/file")).toBe(false);
  });
});
