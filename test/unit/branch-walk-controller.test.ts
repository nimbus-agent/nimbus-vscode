import type { RefCandidate, ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { BranchState } from "../../src/branch/state.js";
import type { ReviewThread } from "../../src/branch/threads.js";
import {
  abs,
  harness,
  NOW,
  noReviews,
  ready,
  T1,
  T2,
  thread,
} from "./helpers/branch-walk-harness.js";

const T3 = thread("t3", "src/c.ts", 3);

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
