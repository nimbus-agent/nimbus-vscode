// Going from a finding to its line.

import { join, resolve } from "node:path";
import type { SecurityFinding } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";
import {
  createSecretScan,
  type PickItem,
  QUICK_PICK_SEPARATOR,
} from "../../src/security/commands.js";
import type { LocatedFinding } from "../../src/security/findings.js";
import type { QueryItemsResult } from "../../src/security/locate.js";
import { finding, make, outcome, ROOT } from "./helpers/security-commands-harness.js";

describe("goTo", () => {
  test("with no scan says to run one first", async () => {
    const t = make();
    await createSecretScan(t.deps).goTo();
    expect(t.info).toHaveBeenCalledWith("Run Scan the Index for Secrets first.");
    expect(t.pick).not.toHaveBeenCalled();
  });

  test("after a scan with no findings says so, rather than opening an empty pick", async () => {
    const { t, s } = await scanned([]);
    await s.goTo();
    expect(t.info).toHaveBeenCalledWith(
      "The last scan of code (filesystem) found no likely secrets.",
    );
    expect(t.pick).not.toHaveBeenCalled();
  });

  test("after a stopped scan with no findings says it stopped before it finished", async () => {
    const t = make();
    t.setDone(Promise.resolve({ ...outcome([]), cancelled: true }));
    const s = createSecretScan(t.deps);
    await s.scan();
    t.info.mockClear();
    await s.goTo();
    expect(t.info).toHaveBeenCalledWith(
      "The last scan of code (filesystem) was stopped before it finished: no likely secrets in the items it checked.",
    );
  });

  async function scanned(
    findings: SecurityFinding[],
    t = make(),
  ): Promise<{ t: ReturnType<typeof make>; s: ReturnType<typeof createSecretScan> }> {
    t.setDone(Promise.resolve(outcome(findings)));
    t.queryItems.mockImplementation(async () => ({
      items: [
        {
          indexPrimaryKey: "filesystem:e1",
          rawMeta: { repoRoot: ROOT, file: "src/config.ts", excerptStartLine: 10 },
        },
        {
          indexPrimaryKey: "filesystem:e3",
          rawMeta: { repoRoot: resolve("/elsewhere"), file: "a.ts", excerptStartLine: 2 },
        },
      ] as unknown as QueryItemsResult["items"],
    }));
    const s = createSecretScan(t.deps);
    await s.scan();
    t.info.mockClear();
    t.pick.mockClear();
    return { t, s };
  }

  const MIXED = [
    finding({ title: "outside", external_id: "e3", item_id: "i3" }),
    finding({ title: "inside" }),
    finding({ title: "linked", type: "message", url: "https://x/1", external_id: "e2" }),
    finding({ title: "unlinked", type: "message", url: null, external_id: "e4" }),
  ];

  test("openable items first, then a separator, then the rest with their reason", async () => {
    const { t, s } = await scanned(MIXED);
    t.pick.mockResolvedValueOnce(undefined);
    await s.goTo();
    const items = (t.pick.mock.calls[0]?.[0] ?? []) as PickItem<LocatedFinding>[];
    const sep = items.findIndex((i) => i.kind === QUICK_PICK_SEPARATOR);
    expect(sep).toBeGreaterThan(0);
    const before = items.slice(0, sep).map((i) => i.label);
    const after = items.slice(sep + 1);
    expect(before.sort()).toEqual(["inside", "linked"]);
    expect(after.map((i) => i.label).sort()).toEqual(["outside", "unlinked"]);
    expect(after.find((i) => i.label === "outside")?.detail).toBe("not in this window");
    expect(after.find((i) => i.label === "unlinked")?.detail).toBe("no link");
    expect(items.find((i) => i.label === "inside")?.description).toContain("src/config.ts:10");
  });

  test("an openable code finding is re-checked at the click and opened at the zero-based line", async () => {
    const { t, s } = await scanned(MIXED);
    t.pick.mockImplementationOnce(async (items) => items.find((i) => i.label === "inside"));
    await s.goTo();
    expect(t.openFileAt).toHaveBeenCalledWith(join(ROOT, "src", "config.ts"), 9);
  });

  test("a realpath that now leads outside opens nothing and says why", async () => {
    const { t, s } = await scanned(MIXED);
    t.setRealpath((p) => (p.endsWith("config.ts") ? resolve("/etc/passwd") : p));
    t.pick.mockImplementationOnce(async (items) => items.find((i) => i.label === "inside"));
    await s.goTo();
    expect(t.openFileAt).not.toHaveBeenCalled();
    expect(t.info).toHaveBeenCalledTimes(1);
  });

  test("a code finding outside the window at scan time opens once its repository is added", async () => {
    const { t, s } = await scanned(MIXED);
    t.setFolders([ROOT, resolve("/elsewhere")]);
    t.pick.mockImplementationOnce(async (items) => items.find((i) => i.label === "outside"));
    await s.goTo();
    expect(t.openFileAt).toHaveBeenCalledWith(join(resolve("/elsewhere"), "a.ts"), 1);
    expect(t.info).not.toHaveBeenCalled();
  });

  test("a code finding still outside the window says so and opens nothing", async () => {
    const { t, s } = await scanned(MIXED);
    t.pick.mockImplementationOnce(async (items) => items.find((i) => i.label === "outside"));
    await s.goTo();
    expect(t.info).toHaveBeenCalledWith("not in this window");
    expect(t.openFileAt).not.toHaveBeenCalled();
  });

  test("a non-openable pick shows its reason and opens nothing", async () => {
    const { t, s } = await scanned(MIXED);
    t.pick.mockImplementationOnce(async (items) => items.find((i) => i.label === "unlinked"));
    await s.goTo();
    expect(t.info).toHaveBeenCalledWith("no link");
    expect(t.openFileAt).not.toHaveBeenCalled();
    expect(t.openExternal).not.toHaveBeenCalled();
  });

  test("a URL item opens the safeUrl result externally", async () => {
    const { t, s } = await scanned(MIXED);
    t.pick.mockImplementationOnce(async (items) => items.find((i) => i.label === "linked"));
    await s.goTo();
    expect(t.openExternal).toHaveBeenCalledWith("https://x/1");
  });

  test("a code finding whose place is not known says why and opens nothing", async () => {
    const { t, s } = await scanned([finding({ external_id: "e9", url: "https://x/9" })]);
    await s.goTo();
    const why = "location unknown — the item has changed since it was scanned";
    expect(t.pick.mock.calls[0]?.[0][0]?.detail).toBe(why);
    expect(t.info).toHaveBeenCalledWith(why);
    expect(t.openFileAt).not.toHaveBeenCalled();
    expect(t.openExternal).not.toHaveBeenCalled();
  });

  test("a finding with an empty title still has a name in the pick", async () => {
    const { t, s } = await scanned([finding({ title: "\n" })]);
    await s.goTo();
    expect(t.pick.mock.calls[0]?.[0][0]?.label).toBe("(untitled)");
  });

  test("labels are one line", async () => {
    const { t, s } = await scanned([finding({ title: "a\nb" })]);
    t.pick.mockResolvedValueOnce(undefined);
    await s.goTo();
    const items = t.pick.mock.calls[0]?.[0] ?? [];
    expect(items[0]?.label).toBe("a b");
  });
});
