import { describe, expect, test } from "vitest";
import {
  actionKey,
  createActionTable,
  lineFromIndex,
  type RowAction,
  type RowActionDeps,
  runRowAction,
  toWireSection,
  urlAction,
} from "../../src/context/row-actions.js";
import type { SignalSection } from "../../src/context/signals.js";

const fileAction: RowAction = { kind: "file", root: "/repo", relPath: "src/a.ts", line: 3 };
const webAction: RowAction = { kind: "url", url: "https://example.test/x" };

const related: SignalSection = {
  id: "related",
  title: "Related",
  rows: [
    { label: "a (function)", detail: "filesystem", iconId: "file", action: fileAction },
    { label: "PR", iconId: "file", action: webAction },
    { label: "plain" },
  ],
};
const problems: SignalSection = {
  id: "problems",
  title: "Problems",
  rows: [
    { label: "Line 1: x", action: { kind: "command", id: "nimbus.context.goToProblem" } },
    { label: "no action" },
  ],
};
const blame: SignalSection = {
  id: "blame",
  title: "History",
  rows: [{ label: "PR #1", action: { kind: "url", url: "https://github.com/o/r/pull/1" } }],
};

describe("toWireSection", () => {
  test("replaces each action with its slot key and drops it", () => {
    const wire = toWireSection(related);
    expect(wire.rows).toEqual([
      { label: "a (function)", detail: "filesystem", iconId: "file", actionKey: "related:0" },
      { label: "PR", iconId: "file", actionKey: "related:1" },
      { label: "plain" },
    ]);
    expect(actionKey("related", 1)).toBe("related:1");
  });

  test("no URL, root or path from an action reaches the wire", () => {
    const text = JSON.stringify(toWireSection(related));
    expect(text).not.toContain("example.test");
    expect(text).not.toContain("/repo");
    expect(text).not.toContain("src/a.ts");
    expect(text).not.toContain('"action"');
  });

  test("identical sections give identical wire text", () => {
    expect(JSON.stringify(toWireSection(related))).toBe(
      JSON.stringify(toWireSection({ ...related })),
    );
  });
});

describe("urlAction", () => {
  test.each(["javascript:alert(1)", "command:nimbus.x", "file:///etc/passwd", "", null, undefined])(
    "refuses %s",
    (raw) => {
      expect(urlAction(raw)).toBeUndefined();
    },
  );

  test("accepts https", () => {
    expect(urlAction("https://github.com/o/r/pull/1")).toEqual({
      kind: "url",
      url: "https://github.com/o/r/pull/1",
    });
  });
});

describe("lineFromIndex", () => {
  test("one-based in, zero-based out", () => {
    expect(lineFromIndex(184)).toBe(183);
    expect(lineFromIndex(1)).toBe(0);
  });

  test.each([0, -3, 1.5, "7", undefined, Number.MAX_SAFE_INTEGER + 2])("%s → top of file", (v) => {
    expect(lineFromIndex(v)).toBe(0);
  });
});

describe("createActionTable", () => {
  test("resolves only the current generation's keys", () => {
    const t = createActionTable();
    t.render(5, [problems, related]);
    expect(t.resolve(5, "related:0")).toEqual(fileAction);
    expect(t.resolve(5, "problems:0")).toEqual({
      kind: "command",
      id: "nimbus.context.goToProblem",
    });
    expect(t.resolve(4, "related:0")).toBeUndefined();
    expect(t.resolve(5, "problems:1")).toBeUndefined();
    expect(t.resolve(5, "related:9")).toBeUndefined();
  });

  test("a section post adds its slots and keeps the render's others", () => {
    const t = createActionTable();
    t.render(5, [problems, related]);
    t.section(5, blame);
    expect(t.resolve(5, "blame:0")).toEqual(blame.rows[0]?.action);
    expect(t.resolve(5, "problems:0")).toBeDefined();
  });

  test("a section post replaces that section's earlier slots", () => {
    const t = createActionTable();
    t.render(5, [related]);
    t.section(5, { ...related, rows: [{ label: "only", action: webAction }] });
    expect(t.resolve(5, "related:0")).toEqual(webAction);
    expect(t.resolve(5, "related:1")).toBeUndefined();
  });

  test("a stale section post changes nothing", () => {
    const t = createActionTable();
    t.render(5, [problems]);
    t.section(4, blame);
    expect(t.resolve(5, "blame:0")).toBeUndefined();
    expect(t.resolve(4, "blame:0")).toBeUndefined();
  });

  test("a later render drops the earlier generation's keys", () => {
    const t = createActionTable();
    t.render(5, [related]);
    t.render(6, [problems]);
    expect(t.resolve(5, "related:0")).toBeUndefined();
    expect(t.resolve(6, "related:0")).toBeUndefined();
    expect(t.resolve(6, "problems:0")).toBeDefined();
  });

  test("a cached section reused in a later generation still acts", () => {
    const t = createActionTable();
    t.render(5, [related]);
    t.render(6, [related]);
    expect(t.resolve(6, "related:0")).toEqual(fileAction);
  });

  test("clear rejects every key", () => {
    const t = createActionTable();
    t.render(5, [problems, related]);
    t.clear();
    expect(t.resolve(5, "related:0")).toBeUndefined();
    expect(t.resolve(5, "problems:0")).toBeUndefined();
  });
});

describe("runRowAction", () => {
  const makeDeps = (real: Record<string, string> = {}, opened = true) => {
    const calls: string[] = [];
    const deps: RowActionDeps = {
      executeCommand: async (id, ...args) => {
        calls.push(`cmd ${id} ${JSON.stringify(args)}`);
      },
      openExternal: async (url) => {
        calls.push(`ext ${url}`);
        return opened;
      },
      realpath: async (p) => {
        calls.push(`realpath ${p}`);
        return real[p.replaceAll("\\", "/")];
      },
      openFile: async (abs, line) => {
        calls.push(`open ${abs.replaceAll("\\", "/")} ${line}`);
      },
      revealConnector: async (id) => {
        calls.push(`reveal ${id}`);
      },
      warn: (m) => {
        calls.push(`warn ${m}`);
      },
    };
    return { deps, calls };
  };
  const file = (relPath: string): RowAction => ({
    kind: "file",
    root: "/repo",
    relPath,
    line: 183,
  });

  test("a command runs with its arguments", async () => {
    const { deps, calls } = makeDeps();
    await runRowAction({ kind: "command", id: "x.y", args: [1] }, deps);
    expect(calls).toEqual(["cmd x.y [1]"]);
  });

  test("a url forged past the builder is refused again", async () => {
    const { deps, calls } = makeDeps();
    await runRowAction({ kind: "url", url: "javascript:alert(1)" }, deps);
    expect(calls.some((c) => c.startsWith("ext"))).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^warn /);
  });

  test("a url the browser will not open warns", async () => {
    const { deps, calls } = makeDeps({}, false);
    await runRowAction({ kind: "url", url: "https://github.com/o/r/pull/1" }, deps);
    expect(calls).toEqual([
      "ext https://github.com/o/r/pull/1",
      "warn Nimbus: the browser could not be opened.",
    ]);
  });

  test("a file inside the repository opens its resolved target at the line", async () => {
    const { deps, calls } = makeDeps({ "/repo": "/repo", "/repo/src/a.ts": "/repo/src/a.ts" });
    await runRowAction(file("src/a.ts"), deps);
    expect(calls.at(-1)).toBe("open /repo/src/a.ts 183");
  });

  test("a file that now resolves outside the repository is refused", async () => {
    const { deps, calls } = makeDeps({ "/repo": "/repo", "/repo/src/a.ts": "/outside/x" });
    await runRowAction(file("src/a.ts"), deps);
    expect(calls.some((c) => c.startsWith("open"))).toBe(false);
    expect(calls.at(-1)).toBe("warn Nimbus: that file is no longer inside this repository.");
  });

  test("a file that now resolves to a secret is refused", async () => {
    const { deps, calls } = makeDeps({ "/repo": "/repo", "/repo/src/a.ts": "/repo/.env" });
    await runRowAction(file("src/a.ts"), deps);
    expect(calls.some((c) => c.startsWith("open"))).toBe(false);
    expect(calls.at(-1)).toBe("warn Nimbus: that file looks like a secret — not opened.");
  });

  test.each(["../x", "/etc/passwd", "C:\\Windows\\x", ""])(
    "a relPath of %s never reaches the filesystem",
    async (rel) => {
      const { deps, calls } = makeDeps({ "/repo": "/repo" });
      await runRowAction(file(rel), deps);
      expect(calls.some((c) => c.startsWith("realpath") || c.startsWith("open"))).toBe(false);
      expect(calls.at(-1)).toBe("warn Nimbus: that file is no longer inside this repository.");
    },
  );

  test("a connector is revealed", async () => {
    const { deps, calls } = makeDeps();
    await runRowAction({ kind: "connector", serviceId: "github" }, deps);
    expect(calls).toEqual(["reveal github"]);
  });
});
