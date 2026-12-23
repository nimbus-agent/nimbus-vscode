import { join } from "node:path";
import type { IncidentDebtSymbol } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { debtPicks, isLocalRoot, resolveDebtFile } from "../../src/incidents/debt-file.js";

const REPO = process.platform === "win32" ? "C:\\work\\pay" : "/work/pay";
const deps = (o: { folders?: string[]; links?: Record<string, string>; dirs?: string[] } = {}) => {
  const asked: string[] = [];
  return {
    asked,
    folders: () => o.folders ?? [REPO],
    realpath: async (p: string) => {
      asked.push(p);
      return o.links?.[p] ?? p;
    },
    isFile: async (p: string) => !(o.dirs ?? []).includes(p),
  };
};
const sym = (name: string, file: string, root = REPO): IncidentDebtSymbol => ({
  name,
  file,
  root,
  incidentCount: 2,
  lastTouchMs: null,
  incidents: [],
});

describe("isLocalRoot", () => {
  it.each([
    ["C:\\work", true],
    ["c:/work", true],
    ["\\\\wsl$\\Ubuntu\\work", true],
    ["/work", false],
    ["\\work", false],
    ["C:work", false],
    ["work", false],
    ["", false],
  ])("on Windows %j is %s", (root, want) => {
    expect(isLocalRoot(root, "win32")).toBe(want);
  });

  it("elsewhere only a path from the root counts", () => {
    expect(isLocalRoot("/work", "linux")).toBe(true);
    expect(isLocalRoot("C:\\work", "darwin")).toBe(false);
    expect(isLocalRoot("work", "linux")).toBe(false);
  });
});

describe("resolveDebtFile", () => {
  it("opens a file inside a window folder, also when the folder is only part of the root", async () => {
    const target = join(REPO, "src", "a.ts");
    expect(await resolveDebtFile(sym("a", "src/a.ts"), deps())).toEqual({ target, folder: REPO });
    const inner = join(REPO, "src");
    expect(await resolveDebtFile(sym("a", "src/a.ts"), deps({ folders: [inner] }))).toEqual({
      target,
      folder: inner,
    });
  });

  it.each([
    ["a relative root", sym("a", "a.ts", "work/pay")],
    ["a path that climbs out", sym("a", "../a.ts")],
    ["an absolute file", sym("a", "/etc/passwd")],
    ["an empty file", sym("a", "")],
  ])("refuses %s before touching the disk", async (_n, s) => {
    const d = deps();
    expect(await resolveDebtFile(s, d)).toBeUndefined();
    expect(d.asked).toEqual([]);
  });

  it("refuses another root, a link out of the folder and a directory", async () => {
    const at = join(REPO, "src");
    const out = join(REPO, "..", "other", "x.ts");
    expect(await resolveDebtFile(sym("a", "a.ts", `${REPO}-2`), deps())).toBeUndefined();
    expect(await resolveDebtFile(sym("a", "src"), deps({ links: { [at]: out } }))).toBeUndefined();
    expect(await resolveDebtFile(sym("a", "src"), deps({ dirs: [at] }))).toBeUndefined();
  });

  it("refuses a secret name, by link too, whichever nested folder is asked first", async () => {
    expect(await resolveDebtFile(sym("a", ".env"), deps())).toBeUndefined();
    const at = join(REPO, "a.ts");
    const links = { [at]: join(REPO, ".env") };
    expect(await resolveDebtFile(sym("a", "a.ts"), deps({ links }))).toBeUndefined();
    const inner = join(REPO, ".env.d");
    for (const folders of [
      [REPO, inner],
      [inner, REPO],
    ]) {
      expect(await resolveDebtFile(sym("a", ".env.d/notes.ts"), deps({ folders }))).toBeUndefined();
    }
  });
});

describe("debtPicks", () => {
  it("lists only what opens, in order, naming the folder only when there are several", async () => {
    const symbols = [sym("b", "b.ts"), sym("x", "x.ts", `${REPO}-2`), sym("a", "a.ts")];
    const one = await debtPicks(symbols, deps());
    expect(one.map((p) => [p.label, p.description])).toEqual([
      ["b", "b.ts"],
      ["a", "a.ts"],
    ]);
    const two = await debtPicks(symbols, deps({ folders: [REPO, `${REPO}-2`] }));
    expect(two.map((p) => p.description)).toEqual(["b.ts · pay", "x.ts · pay-2", "a.ts · pay"]);
  });

  it("shows outside text on one line, with no icon and no address", async () => {
    const [p] = await debtPicks([sym("$(bug)\nx", "src/$(bug).ts")], deps());
    expect(p?.label).toBe("\\$(bug) x");
    expect(p?.description).toBe("src/\\$(bug).ts");
    const [mail] = await debtPicks([sym("a", "dana@acme.example/a.ts")], deps());
    expect(mail?.description).not.toContain("dana@");
    const [blank] = await debtPicks([sym(" ", "a.ts")], deps());
    expect(blank?.label).toBe("(unnamed)");
  });
});
