import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { createSecretScan, type SecretScanDeps } from "../../src/security/commands.js";

import { allMessages, finding, make, outcome, ROOT } from "./helpers/security-commands-harness.js";

// A Gateway that scans in the background and takes a folder (12.14.0 or later).
const modern = (over: Partial<SecretScanDeps> = {}) => {
  const t = make({ scansInBackground: async () => true, ...over });
  t.modal.mockResolvedValue("Scan This Folder");
  return t;
};
const tab = (t: ReturnType<typeof make>): string => String(t.open.mock.calls[0]?.[1]);

describe("scan this folder", () => {
  test("the modal offers the folder first and does not say Nimbus pauses", async () => {
    const t = modern();
    await createSecretScan(t.deps).scan();
    const [, detail, ...items] = t.modal.mock.calls[0] ?? [];
    expect(items).toEqual([
      "Scan This Folder",
      "Scan Code Only",
      "Choose a Source…",
      "Scan Everything",
    ]);
    expect(detail).toContain("you can cancel it");
    expect(detail).not.toContain("answers nothing else");
    expect(t.progresses[0]?.title).toBe("Scanning folder repo for secrets…");
  });

  test("a window with no folder is not offered one", async () => {
    const t = modern();
    t.setFolders([]);
    t.modal.mockResolvedValue("Scan Code Only");
    await createSecretScan(t.deps).scan();
    expect(t.modal.mock.calls[0]?.slice(2)).not.toContain("Scan This Folder");
  });

  test("an older Gateway is not offered one either", async () => {
    const t = make();
    await createSecretScan(t.deps).scan();
    expect(t.modal.mock.calls[0]?.slice(2)).not.toContain("Scan This Folder");
  });

  test("sends the folder alone; the path is in neither the tab, its title nor the log", async () => {
    const t = modern();
    t.setDone(Promise.resolve(outcome([], { root: ROOT })));
    await createSecretScan(t.deps).scan();
    expect(t.securityScan.mock.calls[0]?.[0]).toEqual({ root: ROOT });
    expect(t.open.mock.calls[0]?.[0]).toBe("Secret scan — folder repo.md");
    expect(tab(t)).toContain("No likely secrets in folder repo.");
    for (const text of [tab(t), ...allMessages(t.log), ...allMessages(t.info)]) {
      expect(text).not.toContain(ROOT);
    }
  });

  test("with several folders, asks which; dismissing the pick scans nothing", async () => {
    const other = resolve("/w/other");
    const t = modern();
    t.setFolders([ROOT, other]);
    t.pick.mockImplementationOnce(async (items) => items[1]);
    const s = createSecretScan(t.deps);
    await s.scan();
    expect(t.securityScan.mock.calls[0]?.[0]).toEqual({ root: other });
    t.pick.mockResolvedValueOnce(undefined);
    await s.scan();
    expect(t.securityScan).toHaveBeenCalledTimes(1);
  });

  test("a result that echoes no folder is shown as everything's", async () => {
    const t = modern();
    t.setDone(Promise.resolve(outcome([])));
    await createSecretScan(t.deps).scan();
    expect(t.open.mock.calls[0]?.[0]).toBe("Secret scan — everything indexed.md");
    expect(allMessages(t.info)).toEqual(["Secret scan of everything indexed: no likely secrets."]);
  });

  test("a folder with nothing indexed is never called clean", async () => {
    const t = modern();
    t.setDone(Promise.resolve(outcome([], { root: ROOT, items_scanned: 0 })));
    const s = createSecretScan(t.deps);
    await s.scan();
    await s.goTo();
    const said = "Nimbus holds no indexed code in repo, so nothing was scanned.";
    expect(allMessages(t.info)).toEqual([said, said]);
    expect(tab(t)).toContain(said);
    expect(tab(t)).not.toContain("No likely secrets");
  });

  test("a folder scan stopped before its first item says it was stopped", async () => {
    const t = modern();
    t.setDone(Promise.resolve(outcome([], { root: ROOT, items_scanned: 0, cancelled: true })));
    const s = createSecretScan(t.deps);
    await s.scan();
    await s.goTo();
    for (const m of allMessages(t.info)) expect(m).toContain("stopped before it finished");
  });

  test("a reconnect to an older Gateway behind the dialog scans nothing", async () => {
    let modernNow = true;
    const t = modern({ scansInBackground: async () => modernNow });
    t.modal.mockImplementationOnce(async () => {
      modernNow = false;
      return "Scan This Folder";
    });
    await createSecretScan(t.deps).scan();
    expect(t.securityScan).not.toHaveBeenCalled();
    expect(allMessages(t.error)).toEqual([
      "Nimbus reconnected to an older Gateway, so nothing was scanned. Run the command again.",
    ]);
  });

  test("another scan on the Gateway is said plainly, not as a failure", async () => {
    const t = modern();
    t.securityScan.mockRejectedValueOnce(
      Object.assign(new Error("ERR_SECURITY_SCAN_RUNNING: a secret scan is already running"), {
        code: -32000,
      }),
    );
    await createSecretScan(t.deps).scan();
    expect(allMessages(t.info)).toEqual([
      "Another secret scan is already running on this Gateway. Try again when it finishes.",
    ]);
    expect(t.error).not.toHaveBeenCalled();
  });
});

describe("a finding's own line", () => {
  const scanOne = async (line: number | null | undefined) => {
    const t = modern();
    const f = finding(line === undefined ? {} : { line });
    t.setDone(Promise.resolve(outcome([f], { root: ROOT })));
    const s = createSecretScan(t.deps);
    await s.scan();
    await s.goTo();
    return { md: tab(t), opened: t.openFileAt.mock.calls[0]?.[1] };
  };

  test("replaces the excerpt's start, in the tab and at the click", async () => {
    const { md, opened } = await scanOne(14);
    expect(md).toContain("`src/config.ts` line 14");
    expect(md).not.toMatch(/near line/i);
    expect(md).toContain("Lines are from the index");
    expect(opened).toBe(13);
  });

  test.each([[undefined], [null], [0], [1.5]])("%s keeps the excerpt's start", async (line) => {
    const { md, opened } = await scanOne(line);
    expect(md).toContain("`src/config.ts` near line 10");
    expect(opened).toBe(9);
  });
});
