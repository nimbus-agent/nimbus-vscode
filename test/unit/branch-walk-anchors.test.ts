// Where a thread lands: anchors, drift and the fallback document.

import type { RefCandidate } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  abs,
  harness,
  NOW,
  noReviews,
  ready,
  T1,
  T2,
  thread,
  WIN,
} from "./helpers/branch-walk-harness.js";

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
