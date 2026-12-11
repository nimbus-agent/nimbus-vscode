import type { RefCandidate, ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { HandledMark, HandledMarks } from "../../src/branch/handled.js";
import type { BranchState } from "../../src/branch/state.js";
import type { ReviewThread } from "../../src/branch/threads.js";
import {
  createWalkController,
  type StepPresenter,
  type WalkControllerDeps,
} from "../../src/branch/walk-controller.js";

const WIN = process.platform === "win32";
const ROOT = WIN ? "C:\\repo" : "/repo";
const abs = (p: string): string => (WIN ? `${ROOT}\\${p.replaceAll("/", "\\")}` : `${ROOT}/${p}`);
const NOW = 1_700_000_000_000;

function thread(key: string, path: string | null, line: number | null): ReviewThread {
  const root = {
    id: key,
    authorName: "bob",
    body: `body of ${key}`,
    modifiedAt: NOW - 1000,
    url: null,
    path,
    line,
    inReplyTo: null,
  } as ReviewEntry;
  return { key, root, replies: [], path, line, lastActivityAt: NOW - 1000 };
}

const PR = { id: "pr1", url: "https://github.com/o/r/pull/1" } as RefCandidate;

function ready(
  threads: ReviewThread[],
  over: Partial<{ branch: string; pr: RefCandidate | undefined }> = {},
): BranchState {
  return {
    kind: "ready",
    repoRoot: ROOT,
    branch: over.branch ?? "feat",
    forge: { service: "github", repo: "o/r", host: "github.com" },
    pr: "pr" in over ? over.pr : PR,
    prDraft: undefined,
    run: undefined,
    reviews: { reviews: [], reviewsTruncated: false, threads, truncated: false },
    error: undefined,
    checkedAt: NOW,
  };
}

// The same ready state with the reviews read dropped, as before they load.
const noReviews = (s: BranchState): BranchState =>
  s.kind === "ready" ? { ...s, reviews: undefined } : s;

const T1 = thread("t1", "src/a.ts", 42);
const T2 = thread("t2", "src/b.ts", 7);
const T3 = thread("t3", "src/c.ts", 3);

type RevealResult = Awaited<ReturnType<StepPresenter["reveal"]>>;

function harness(initial: BranchState, opts: { pick?: (string | undefined)[] } = {}) {
  const calls: string[] = [];
  const infos: string[] = [];
  const picks: (readonly string[])[] = [];
  const actions: [string, string][] = [];
  const docs: { title: string; content: string }[] = [];
  const hoverSaw: (string | undefined)[] = [];
  let state = initial;
  let marks: Map<string, HandledMark> = new Map();
  let reveal: (absPath: string, line: number) => Promise<RevealResult> = async (_p, line) => ({
    line0: line - 1,
    clamped: false,
    dirty: false,
  });
  const changed = new Set<string>();
  const binary = new Set<string>();
  const pickQueue = [...(opts.pick ?? [])];
  // Holds showDocument / looksBinary open so a test can move the walk on while
  // a fallback is still waiting.
  let holdDoc: Promise<void> | undefined;
  let holdBinary: Promise<void> | undefined;
  const presenter: StepPresenter = {
    reveal: (p, l) => {
      calls.push(`reveal ${p} ${l}`);
      return reveal(p, l);
    },
    showHover: async () => {
      calls.push("showHover");
      hoverSaw.push(c.active()?.key);
    },
    showDocument: async (title, content) => {
      calls.push("showDocument");
      docs.push({ title, content });
      await holdDoc;
    },
    clear: () => {
      calls.push("clear");
    },
  };
  const deps: WalkControllerDeps = {
    state: () => state,
    marks: (_k): HandledMarks => marks,
    showHandled: () => false,
    fileChanged: (_r, p) => changed.has(p),
    looksBinary: async (p) => {
      await holdBinary;
      return binary.has(p);
    },
    presenter,
    pickAction: async (items) => {
      picks.push(items);
      return pickQueue.shift();
    },
    onAction: async (action, key) => {
      actions.push([action, key]);
    },
    onActiveChange: () => {
      calls.push("onActiveChange");
    },
    info: (m) => {
      infos.push(m);
    },
    now: () => NOW,
  };
  const c = createWalkController(deps);
  return {
    c,
    calls,
    infos,
    picks,
    actions,
    docs,
    hoverSaw,
    changed,
    binary,
    setState: (s: BranchState) => {
      state = s;
    },
    setMarks: (m: Map<string, HandledMark>) => {
      marks = m;
    },
    holdDocument: (p: Promise<void>) => {
      holdDoc = p;
    },
    holdBinaryCheck: (p: Promise<void>) => {
      holdBinary = p;
    },
    setReveal: (f: typeof reveal) => {
      reveal = f;
    },
  };
}

describe("next / previous", () => {
  it("reveals the first thread, commits active, then asks for the hover", async () => {
    const h = harness(ready([T1, T2]));
    await h.c.next();
    expect(h.calls).toEqual([`reveal ${abs("src/a.ts")} 42`, "onActiveChange", "showHover"]);
    expect(h.c.active()).toEqual({
      key: "t1",
      anchor: { absPath: abs("src/a.ts"), line0: 41 },
      drift: false,
    });
  });

  it("the active step is already committed when the hover is asked for", async () => {
    const h = harness(ready([T1]));
    await h.c.next();
    expect(h.hoverSaw).toEqual(["t1"]);
  });

  it("second next reveals thread 2, previous goes back", async () => {
    const h = harness(ready([T1, T2]));
    await h.c.next();
    await h.c.next();
    expect(h.c.active()?.key).toBe("t2");
    await h.c.previous();
    expect(h.c.active()?.key).toBe("t1");
  });

  it("skips a thread marked handled", async () => {
    const h = harness(ready([T1, T2, T3]));
    await h.c.next();
    await h.c.next(); // t2 active
    h.setMarks(new Map([["t2", { at: NOW }]]));
    await h.c.next();
    expect(h.c.active()?.key).toBe("t3");
  });

  it("says nothing is left when every thread is handled", async () => {
    const h = harness(ready([T1]));
    h.setMarks(new Map([["t1", { at: NOW }]]));
    await h.c.next();
    expect(h.infos).toEqual(["Nimbus: no review comments left on this branch."]);
    expect(h.calls).toEqual([]);
  });

  it("says there is no PR with comments when there is no PR or no threads", async () => {
    const h = harness(ready([T1], { pr: undefined }));
    await h.c.next();
    h.setState(ready([]));
    await h.c.previous();
    h.setState({ kind: "idle", reason: { kind: "no-repo" }, checkedAt: NOW });
    await h.c.next();
    expect(h.infos).toEqual(
      Array(3).fill("Nimbus: no pull request with comments for this branch."),
    );
  });

  it("a later next wins over a slower earlier one", async () => {
    const h = harness(ready([T1, T2]));
    let release: (() => void) | undefined;
    h.setReveal(async (p, l) => {
      if (p === abs("src/a.ts")) await new Promise<void>((r) => (release = r));
      return { line0: l - 1, clamped: false, dirty: false };
    });
    const first = h.c.next(); // t1, held
    await Promise.resolve();
    await h.c.previous(); // nothing active yet: the last thread, t2
    release?.();
    await first;
    expect(h.c.active()?.key).toBe("t2");
    expect(h.calls.filter((c) => c === "showHover")).toHaveLength(1);
  });

  it("a later goTo wins over a slower earlier one", async () => {
    const h = harness(ready([T1, T2]));
    let release: (() => void) | undefined;
    h.setReveal(async (p, l) => {
      if (p === abs("src/a.ts")) await new Promise<void>((r) => (release = r));
      return { line0: l - 1, clamped: false, dirty: false };
    });
    const first = h.c.goTo("t1");
    await Promise.resolve();
    await h.c.goTo("t2");
    release?.();
    await first;
    expect(h.c.active()?.key).toBe("t2");
    expect(h.calls.filter((c) => c === "showHover")).toHaveLength(1);
  });
});

describe("a fallback that a later step overtook", () => {
  const gate = () => {
    let release = () => {};
    const p = new Promise<void>((r) => {
      release = r;
    });
    return { p, release };
  };

  it("does not offer its picker once the walk moved on while the document opened", async () => {
    const h = harness(ready([thread("c", null, null), T1]));
    const g = gate();
    h.holdDocument(g.p);
    const first = h.c.next(); // the conversation thread, its document held open
    await Promise.resolve();
    await h.c.goTo("t1");
    g.release();
    await first;
    expect(h.picks).toEqual([]);
    expect(h.c.active()?.key).toBe("t1");
  });

  it("says nothing about a missing file once the walk moved on during the binary check", async () => {
    const h = harness(ready([T1, T2]));
    const g = gate();
    h.setReveal(async (p, l) =>
      p === abs("src/a.ts") ? { missing: true } : { line0: l - 1, clamped: false, dirty: false },
    );
    h.holdBinaryCheck(g.p);
    const first = h.c.goTo("t1");
    await Promise.resolve();
    await Promise.resolve();
    await h.c.goTo("t2");
    g.release();
    await first;
    expect(h.infos).toEqual([]);
    expect(h.calls).not.toContain("showDocument");
    expect(h.c.active()?.key).toBe("t2");
  });
});

describe("position in the card", () => {
  const header = (h: ReturnType<typeof harness>, p: string, line0: number): string | undefined =>
    h.c.card(abs(p), line0)?.text[0];
  const ofParts = (text: string | undefined): [number, number] => {
    const m = /comment (\d+) of (\d+)$/.exec(text ?? "");
    return [Number(m?.[1]), Number(m?.[2])];
  };

  it("a just-handled active thread counts among the visible ones it precedes", async () => {
    const h = harness(ready([T1, T2, T3]));
    await h.c.next(); // t1
    h.setMarks(new Map([["t1", { at: NOW }]]));
    expect(header(h, "src/a.ts", 41)).toContain("comment 1 of 3");
    await h.c.next(); // t2
    h.setMarks(
      new Map([
        ["t1", { at: NOW }],
        ["t2", { at: NOW }],
      ]),
    );
    expect(header(h, "src/b.ts", 6)).toContain("comment 1 of 2");
    await h.c.next(); // t3
    h.setMarks(
      new Map([
        ["t1", { at: NOW }],
        ["t2", { at: NOW }],
        ["t3", { at: NOW }],
      ]),
    );
    expect(header(h, "src/c.ts", 2)).toContain("comment 1 of 1");
  });

  it("position never exceeds count, whichever threads are hidden", async () => {
    const keys = ["t1", "t2", "t3"];
    const lines: Record<string, [string, number]> = {
      t1: ["src/a.ts", 41],
      t2: ["src/b.ts", 6],
      t3: ["src/c.ts", 2],
    };
    for (const activeKey of keys) {
      for (let mask = 0; mask < 8; mask++) {
        const h = harness(ready([T1, T2, T3]));
        await h.c.goTo(activeKey);
        h.setMarks(new Map(keys.filter((_k, i) => (mask >> i) & 1).map((k) => [k, { at: NOW }])));
        const [p, l] = lines[activeKey] ?? ["", 0];
        const [position, count] = ofParts(header(h, p, l));
        expect(position).toBeGreaterThanOrEqual(1);
        expect(position).toBeLessThanOrEqual(count);
      }
    }
  });
});

describe("anchors and drift", () => {
  it("clamped reveal answers the card only on the line actually used", async () => {
    const h = harness(ready([T1]));
    h.setReveal(async () => ({ line0: 9, clamped: true, dirty: false }));
    await h.c.next();
    expect(h.c.active()?.drift).toBe(true);
    const card = h.c.card(abs("src/a.ts"), 9);
    expect(card?.text).toContain("Line is from the PR's version; it may have moved.");
    expect(card?.text[0]).toContain("comment 1 of 1");
    expect(h.c.card(abs("src/a.ts"), 41)).toBeUndefined();
  });

  it.runIf(WIN)("card matches a path with the drive letter in other case", async () => {
    const h = harness(ready([T1]));
    await h.c.next();
    expect(h.c.card(abs("src/a.ts").replace(/^C:/, "c:"), 41)).toBeDefined();
  });

  it("a line step's card offers Suggest a fix; a file step's does not", async () => {
    const h = harness(ready([T1, thread("f", "src/f.ts", null)]));
    await h.c.next();
    expect(h.c.card(abs("src/a.ts"), 41)?.actions).toContain("Suggest a fix");
    await h.c.next();
    expect(h.c.card(abs("src/f.ts"), 0)?.actions).toContain("Draft reply");
    expect(h.c.card(abs("src/f.ts"), 0)?.actions).not.toContain("Suggest a fix");
  });

  it("dirty document means drift", async () => {
    const h = harness(ready([T1]));
    h.setReveal(async (_p, l) => ({ line0: l - 1, clamped: false, dirty: true }));
    await h.c.next();
    expect(h.c.card(abs("src/a.ts"), 41)?.text).toContain(
      "Line is from the PR's version; it may have moved.",
    );
  });

  it("a changed file means drift", async () => {
    const h = harness(ready([T1]));
    h.changed.add("src/a.ts");
    await h.c.next();
    expect(h.c.active()?.drift).toBe(true);
  });

  it("no drift line without drift; card includes the Open on GitHub action", async () => {
    const h = harness(ready([T1]));
    await h.c.next();
    const card = h.c.card(abs("src/a.ts"), 41);
    expect(card?.text).not.toContain("Line is from the PR's version; it may have moved.");
    expect(card?.actions).toContain("Open on GitHub");
  });

  it("a file-level thread reveals the top of the file without drift", async () => {
    const h = harness(ready([thread("f", "src/a.ts", null)]));
    await h.c.next();
    expect(h.calls[0]).toBe(`reveal ${abs("src/a.ts")} 1`);
    expect(h.c.active()).toEqual({
      key: "f",
      anchor: { absPath: abs("src/a.ts"), line0: 0 },
      drift: false,
    });
  });

  it("card is undefined once the branch changed under the active step", async () => {
    const h = harness(ready([T1, T2]));
    await h.c.next();
    h.setState(ready([T1, T2], { branch: "other" }));
    expect(h.c.card(abs("src/a.ts"), 41)).toBeUndefined();
  });

  it("card is undefined once the state has no reviews at all", async () => {
    const h = harness(ready([T1, T2]));
    await h.c.next();
    h.setState(noReviews(ready([T1, T2])));
    expect(h.c.card(abs("src/a.ts"), 41)).toBeUndefined();
  });

  it("card is undefined once the thread left the state", async () => {
    const h = harness(ready([T1, T2]));
    await h.c.next();
    h.setState(ready([T2]));
    expect(h.c.card(abs("src/a.ts"), 41)).toBeUndefined();
  });
});

describe("fallback to the thread document", () => {
  it("missing file: info, clear, document, pick; then next goes on", async () => {
    const h = harness(ready([T1, T2]));
    h.setReveal(async (p, l) =>
      p === abs("src/a.ts") ? { missing: true } : { line0: l - 1, clamped: false, dirty: false },
    );
    await h.c.next();
    expect(h.infos).toEqual(["Nimbus: src/a.ts isn't in your checkout — showing the thread."]);
    expect(h.calls).toEqual([
      `reveal ${abs("src/a.ts")} 42`,
      "clear",
      "onActiveChange",
      "showDocument",
    ]);
    expect(h.docs[0]?.title).toBe("Review thread.txt");
    expect(h.docs[0]?.content).toContain("body of t1");
    expect(h.picks).toEqual([
      ["Draft reply", "Mark handled", "Open on GitHub", "Previous comment", "Next comment"],
    ]);
    expect(h.c.active()).toEqual({ key: "t1", drift: false });
    await h.c.next();
    expect(h.c.active()?.key).toBe("t2");
  });

  it("says a file it cannot open is binary, not missing, when it is", async () => {
    const h = harness(ready([T1]));
    h.setReveal(async () => ({ missing: true }));
    h.binary.add(abs("src/a.ts"));
    await h.c.next();
    expect(h.infos).toEqual(["Nimbus: src/a.ts is a binary file — showing the thread."]);
    expect(h.docs[0]?.title).toBe("Review thread.txt");
  });

  it("clamps a long missing path to its first line, 80 chars", async () => {
    const long = `${"x".repeat(100)}\nsecond`;
    const h = harness(ready([thread("l", long, 1)]));
    h.setReveal(async () => ({ missing: true }));
    await h.c.next();
    expect(h.infos[0]).toBe(
      `Nimbus: ${"x".repeat(80)} isn't in your checkout — showing the thread.`,
    );
  });

  it("refused path: fixed info, no reveal", async () => {
    const h = harness(ready([thread("r", "../etc/passwd", 1)]));
    await h.c.next();
    expect(h.infos).toEqual(["Nimbus: this comment's file path was refused — showing the thread."]);
    expect(h.calls.some((c) => c.startsWith("reveal"))).toBe(false);
    expect(h.calls).toContain("showDocument");
  });

  it("conversation thread: no reveal, no info, document and pick", async () => {
    const h = harness(ready([thread("c", null, null)]));
    await h.c.next();
    expect(h.calls).toEqual(["clear", "onActiveChange", "showDocument"]);
    expect(h.infos).toEqual([]);
    expect(h.picks).toHaveLength(1);
  });

  it("no Open item without a safe URL; Mark unhandled when handled", async () => {
    const noUrlPr = { id: "pr1", url: null } as RefCandidate;
    const h = harness(ready([thread("c", null, null)], { pr: noUrlPr }));
    h.setMarks(new Map([["c", { at: NOW }]]));
    await h.c.goTo("c");
    expect(h.picks[0]).toEqual([
      "Draft reply",
      "Mark unhandled",
      "Previous comment",
      "Next comment",
    ]);
  });

  it("dismissed pick does nothing", async () => {
    const h = harness(ready([thread("c", null, null), T1]), { pick: [undefined] });
    await h.c.next();
    expect(h.actions).toEqual([]);
    expect(h.c.active()?.key).toBe("c");
  });

  it("pick Next comment reveals the next thread", async () => {
    const h = harness(ready([thread("c", null, null), T1]), { pick: ["Next comment"] });
    await h.c.next();
    expect(h.c.active()?.key).toBe("t1");
    expect(h.calls).toContain(`reveal ${abs("src/a.ts")} 42`);
  });

  it("pick Previous comment goes back a thread", async () => {
    const h = harness(ready([T1, thread("c", null, null)]), { pick: ["Previous comment"] });
    await h.c.next();
    await h.c.next(); // the conversation thread; its picker answers Previous
    expect(h.c.active()?.key).toBe("t1");
  });

  it("pick Mark handled and Open route to onAction with the key", async () => {
    const h = harness(ready([thread("c", null, null)]), {
      pick: ["Mark handled", "Open on GitHub"],
    });
    await h.c.next();
    await h.c.goTo("c");
    expect(h.actions).toEqual([
      ["mark", "c"],
      ["open", "c"],
    ]);
  });

  it("pick Draft reply routes to onAction draft with the key; Suggest a fix is never offered", async () => {
    const h = harness(ready([thread("c", null, null)]), { pick: ["Draft reply"] });
    await h.c.next();
    expect(h.actions).toEqual([["draft", "c"]]);
    expect(h.picks[0]).not.toContain("Suggest a fix");
  });

  it("pick Mark unhandled routes to onAction unmark with the key", async () => {
    const h = harness(ready([thread("c", null, null)]), { pick: ["Mark unhandled"] });
    h.setMarks(new Map([["c", { at: NOW }]]));
    await h.c.goTo("c");
    expect(h.actions).toEqual([["unmark", "c"]]);
  });
});

describe("goTo", () => {
  it("ignores a key not in the state", async () => {
    const h = harness(ready([T1]));
    await h.c.goTo("nope");
    expect(h.calls).toEqual([]);
    expect(h.c.active()).toBeUndefined();
  });
});

describe("onStateChange", () => {
  it("clears on a branch change", async () => {
    const h = harness(ready([T1]));
    await h.c.next();
    h.calls.length = 0;
    const s = ready([T1], { branch: "other" });
    h.setState(s);
    h.c.onStateChange(s);
    expect(h.c.active()).toBeUndefined();
    expect(h.calls).toEqual(["clear", "onActiveChange"]);
  });

  it("clears when the state still has the PR but no review data", async () => {
    const h = harness(ready([T1]));
    await h.c.next();
    h.c.onStateChange(noReviews(ready([T1])));
    expect(h.c.active()).toBeUndefined();
  });

  it("clears when the active thread is gone under the same target", async () => {
    const h = harness(ready([T1, T2]));
    await h.c.next();
    h.c.onStateChange(ready([T2]));
    expect(h.c.active()).toBeUndefined();
  });

  it("a first reveal still in flight across a branch switch never lands", async () => {
    const h = harness(ready([T1]));
    let release: (() => void) | undefined;
    h.setReveal(async (_p, l) => {
      await new Promise<void>((r) => (release = r));
      return { line0: l - 1, clamped: false, dirty: false };
    });
    const first = h.c.next();
    await Promise.resolve();
    const s = ready([T1], { branch: "other" });
    h.setState(s);
    h.c.onStateChange(s);
    release?.();
    await first;
    expect(h.c.active()).toBeUndefined();
    expect(h.calls).not.toContain("showHover");
  });

  it("a first reveal in flight survives a change that keeps its target and thread", async () => {
    const h = harness(ready([T1]));
    let release: (() => void) | undefined;
    h.setReveal(async (_p, l) => {
      await new Promise<void>((r) => (release = r));
      return { line0: l - 1, clamped: false, dirty: false };
    });
    const first = h.c.next();
    await Promise.resolve();
    h.c.onStateChange(ready([T1, T2]));
    release?.();
    await first;
    expect(h.c.active()?.key).toBe("t1");
    expect(h.calls).toContain("showHover");
  });

  it("keeps the step when the target and thread are unchanged", async () => {
    const h = harness(ready([T1, T2]));
    await h.c.next();
    h.calls.length = 0;
    h.c.onStateChange(ready([T1, T2]));
    expect(h.c.active()?.key).toBe("t1");
    expect(h.calls).toEqual([]);
  });
});

describe("shown snapshot", () => {
  const withReply = (t: ReviewThread): ReviewThread => ({
    ...t,
    replies: [{ ...t.root, id: `${t.key}-late`, inReplyTo: t.key } as ReviewEntry],
  });

  it("records the thread a card rendered", async () => {
    const h = harness(ready([T1]));
    await h.c.goTo("t1");
    h.c.card(abs("src/a.ts"), 41);
    h.setState(ready([withReply(T1)]));
    expect(h.c.shown("t1")).toEqual({ prKey: "github:pr1", thread: T1 });
  });

  it("records the thread a fallback document showed", async () => {
    const bare = thread("t9", null, null);
    const h = harness(ready([bare]));
    await h.c.goTo("t9");
    expect(h.c.shown("t9")?.thread).toEqual(bare);
  });

  it.each([
    ["idle", { kind: "idle", reason: { kind: "no-repo" }, checkedAt: 0 } as BranchState],
    ["no PR", ready([T1], { pr: undefined })],
    ["another PR", ready([T1], { pr: { id: "pr2" } as RefCandidate })],
  ])("onStateChange to %s clears it, with no active step too", async (_n, next) => {
    const h = harness(ready([T1]));
    await h.c.goTo("t1");
    h.c.card(abs("src/a.ts"), 41);
    h.setState(next);
    h.c.onStateChange(next);
    expect(h.c.active()).toBeUndefined();
    expect(h.c.shown("t1")).toBeUndefined();
  });

  it("onStateChange on the same PR keeps it", async () => {
    const h = harness(ready([T1]));
    await h.c.goTo("t1");
    h.c.card(abs("src/a.ts"), 41);
    const next = ready([withReply(T1)]);
    h.setState(next);
    h.c.onStateChange(next);
    expect(h.c.shown("t1")?.thread).toEqual(T1);
  });
});
