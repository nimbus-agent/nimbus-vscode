import type { WhyPeek } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";

import {
  createPeekHover,
  HOVER_SETTLE_MS,
  type PeekHoverDeps,
} from "../../src/briefs/peek-hover.js";
import type { Logger } from "../../src/logging.js";

const silentLog: Logger = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
} as unknown as Logger;

const TARGET = { ref: "src/a.ts", line: 3 };

function fullPeek(over: Partial<WhyPeek> = {}): WhyPeek {
  return {
    subject: { repoRoot: "/r", filePath: "src/a.ts", lineNo: 4 },
    author: "Robin Hale",
    authorEmail: null,
    commitSha: "abcdef1234",
    committedAt: 0,
    commitSubject: "fix: thing",
    pr: null,
    ticket: null,
    hasMore: false,
    ...over,
  };
}

interface Harness {
  deps: PeekHoverDeps;
  calls: Array<{ ref: string; line: number }>;
  settles: number[];
}

function harness(over: Partial<PeekHoverDeps> = {}): Harness {
  const calls: Array<{ ref: string; line: number }> = [];
  const settles: number[] = [];
  const deps: PeekHoverDeps = {
    peek: async (p) => {
      calls.push(p);
      return fullPeek();
    },
    relativise: (ref) => ref,
    enabled: () => true,
    settle: async (ms) => {
      settles.push(ms);
    },
    now: () => 0,
    log: silentLog,
    ...over,
  };
  return { deps, calls, settles };
}

const live = (): { isCancellationRequested: boolean } => ({ isCancellationRequested: false });

describe("createPeekHover", () => {
  test("returns undefined and never calls the Gateway when disabled", async () => {
    const h = harness({ enabled: () => false });
    const hover = createPeekHover(h.deps);
    expect(await hover.provide({ target: TARGET, docKey: "d1", token: live() })).toBeUndefined();
    expect(h.calls).toEqual([]);
  });

  // The review walkthrough's card owns the active step's line; the blame hover
  // yields there. Checked on the RAW editor target, before relativising, so the
  // comparison is against the same absolute path the walkthrough anchored.
  test("returns undefined and never calls the Gateway on a suppressed line", async () => {
    const seen: unknown[] = [];
    const relativised: string[] = [];
    const h = harness({
      suppressed: (t) => {
        seen.push(t);
        return t.line === 3;
      },
      relativise: (ref) => {
        relativised.push(ref);
        return ref;
      },
    });
    const hover = createPeekHover(h.deps);
    const raw = { ref: "/abs/src/a.ts", line: 3 };
    expect(await hover.provide({ target: raw, docKey: "d1", token: live() })).toBeUndefined();
    expect(h.calls).toEqual([]);
    expect(seen).toEqual([raw]);
    expect(relativised).toEqual([]);
    // The next line is not the walkthrough's: blame answers as usual.
    expect(
      await hover.provide({ target: { ...raw, line: 4 }, docKey: "d1", token: live() }),
    ).toBeDefined();
    expect(h.calls).toHaveLength(1);
  });

  test("settles before calling, so a sweeping cursor costs nothing", async () => {
    const h = harness();
    const hover = createPeekHover(h.deps);
    await hover.provide({ target: TARGET, docKey: "d1", token: live() });
    expect(h.settles).toEqual([HOVER_SETTLE_MS]);
  });

  test("returns the facts and the Why link apart on a hit", async () => {
    const h = harness();
    const hover = createPeekHover(h.deps);
    const out = await hover.provide({ target: TARGET, docKey: "d1", token: live() });
    expect(out?.facts).toContain("**Robin Hale**");
    expect(out?.facts).not.toContain("command:");
    expect(out?.link).toContain("command:nimbus.brief.why?");
  });

  // Found in live verification, not here: the conversion used to live inside
  // `peek`, so the RPC got a relative ref while the renderer got the raw editor
  // path — and the rendered "Why? →" link therefore carried the absolute path.
  // Clicking it hands nimbus.brief.why pre-resolved args, which that command
  // trusts over the editor, so the absolute path would have gone to the Gateway.
  test("relativises once, for both the call and the rendered link", async () => {
    const h = harness({ relativise: () => "src/a.ts" });
    const hover = createPeekHover(h.deps);
    const out =
      (
        await hover.provide({
          target: { ref: "c:\\gitrep\\nimbus-vscode\\src\\a.ts", line: 3 },
          docKey: "d1",
          token: live(),
        })
      )?.link ?? "";

    expect(h.calls).toEqual([{ ref: "src/a.ts", line: 3 }]);
    expect(out).toContain(
      `command:nimbus.brief.why?${encodeURIComponent(JSON.stringify([{ ref: "src/a.ts", line: 3 }]))}`,
    );
    expect(out).not.toContain("gitrep");
    expect(out).not.toContain("c%3A"); // the encoded "c:" drive prefix
  });

  test("a token cancelled during the settle skips the call entirely", async () => {
    const token = { isCancellationRequested: false };
    const h = harness({
      settle: async () => {
        token.isCancellationRequested = true;
      },
    });
    const hover = createPeekHover(h.deps);
    expect(await hover.provide({ target: TARGET, docKey: "d1", token })).toBeUndefined();
    expect(h.calls).toEqual([]);
  });

  // The RPC takes no abort argument, so a token cancelled mid-flight cannot
  // stop the round trip — it can only stop the stale reply being rendered.
  test("a token cancelled mid-flight discards the reply", async () => {
    const token = { isCancellationRequested: false };
    const h = harness({
      peek: async () => {
        token.isCancellationRequested = true;
        return fullPeek();
      },
    });
    const hover = createPeekHover(h.deps);
    expect(await hover.provide({ target: TARGET, docKey: "d1", token })).toBeUndefined();
  });

  // The in-flight case: the older call has already reached the Gateway when a
  // newer hover arrives. Its reply comes back stale and must be dropped.
  test("a reply that arrives after a newer hover is discarded", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((res) => {
      release = res;
    });
    let entered: (() => void) | undefined;
    const firstEntered = new Promise<void>((res) => {
      entered = res;
    });
    let first = true;
    const h = harness({
      peek: async () => {
        if (first) {
          first = false;
          entered?.();
          await gate;
          return fullPeek({ author: "STALE" });
        }
        return fullPeek({ author: "FRESH" });
      },
    });
    const hover = createPeekHover(h.deps);
    const older = hover.provide({ target: TARGET, docKey: "d1", token: live() });
    await firstEntered; // the older call is now waiting on the Gateway
    const newer = hover.provide({
      target: { ref: "src/a.ts", line: 9 },
      docKey: "d1",
      token: live(),
    });
    expect((await newer)?.facts).toContain("FRESH");
    release?.();
    expect(await older).toBeUndefined();
  });

  // The cheaper case, and the one that actually saves traffic: a hover
  // superseded during the settle never reaches the Gateway at all. This is what
  // makes a cursor swept down a file cost one request rather than dozens.
  test("a hover superseded during the settle never calls the Gateway", async () => {
    const h = harness();
    const hover = createPeekHover(h.deps);
    const older = hover.provide({ target: TARGET, docKey: "d1", token: live() });
    const newer = hover.provide({
      target: { ref: "src/a.ts", line: 9 },
      docKey: "d1",
      token: live(),
    });
    expect(await older).toBeUndefined();
    expect(await newer).toBeDefined();
    expect(h.calls).toEqual([{ ref: "src/a.ts", line: 9 }]);
  });

  test("hovers on different documents do not supersede each other", async () => {
    const h = harness();
    const hover = createPeekHover(h.deps);
    const a = await hover.provide({ target: TARGET, docKey: "d1", token: live() });
    const b = await hover.provide({ target: TARGET, docKey: "d2", token: live() });
    expect(a).toBeDefined();
    expect(b).toBeDefined();
  });

  test("declines when the Gateway resolved nothing", async () => {
    const h = harness({
      peek: async () =>
        fullPeek({ subject: null, author: null, commitSha: null, commitSubject: null }),
    });
    const hover = createPeekHover(h.deps);
    expect(await hover.provide({ target: TARGET, docKey: "d1", token: live() })).toBeUndefined();
  });

  // A hover that throws a visible error on every mouse-rest would be unusable,
  // and this surface is ambient rather than requested.
  test("a failing call is logged and declined, never surfaced", async () => {
    const logged: string[] = [];
    const h = harness({
      peek: async () => {
        throw new Error("IPC client is not connected");
      },
      log: { ...silentLog, debug: (m: string) => logged.push(m) } as unknown as Logger,
    });
    const hover = createPeekHover(h.deps);
    expect(await hover.provide({ target: TARGET, docKey: "d1", token: live() })).toBeUndefined();
    expect(logged.join(" ")).toContain("IPC client is not connected");
  });

  describe("service line", () => {
    test("is its own part; the others are unchanged, and it gets the raw absolute path", async () => {
      const seen: string[] = [];
      const plain = harness({ relativise: () => "src/a.ts" });
      const withLine = harness({
        relativise: () => "src/a.ts",
        serviceLine: (p) => {
          seen.push(p);
          return "Service: pay · owners: x";
        },
      });
      const raw = { ref: "/abs/repo/src/a.ts", line: 3 };
      const before = await createPeekHover(plain.deps).provide({
        target: raw,
        docKey: "d1",
        token: live(),
      });
      const out = await createPeekHover(withLine.deps).provide({
        target: raw,
        docKey: "d1",
        token: live(),
      });
      expect(seen).toEqual(["/abs/repo/src/a.ts"]);
      expect(out?.service).toBe("Service: pay · owners: x");
      expect(out?.facts).toBe(before?.facts);
      expect(out?.link).toBe(before?.link);
      expect(before?.service).toBeUndefined();
    });

    test("escapes markdown, so a catalog value cannot become a link", async () => {
      const h = harness({ serviceLine: () => "Service: [x](command:nimbus.evil)" });
      const out = await createPeekHover(h.deps).provide({
        target: TARGET,
        docKey: "d1",
        token: live(),
      });
      expect(out?.service).toContain("\\[x\\]");
      expect(out?.service).not.toContain("[x](");
      expect(out?.link).not.toContain("nimbus.evil");
    });

    test("is not called when disabled, suppressed, or when peek fails", async () => {
      let called = 0;
      const serviceLine = () => {
        called++;
        return "Service: s";
      };
      await createPeekHover(harness({ enabled: () => false, serviceLine }).deps).provide({
        target: TARGET,
        docKey: "d1",
        token: live(),
      });
      await createPeekHover(
        harness({
          peek: async () => {
            throw new Error("down");
          },
          serviceLine,
        }).deps,
      ).provide({ target: TARGET, docKey: "d2", token: live() });
      expect(called).toBe(0);
    });

    test("a throwing service line still yields the blame hover", async () => {
      const h = harness({
        serviceLine: () => {
          throw new Error("catalog exploded");
        },
      });
      const out = await createPeekHover(h.deps).provide({
        target: TARGET,
        docKey: "d1",
        token: live(),
      });
      expect(out?.facts).toBeDefined();
      expect(out?.service).toBeUndefined();
    });

    test("an undefined line leaves no service part", async () => {
      const h = harness({ serviceLine: () => undefined });
      const out = await createPeekHover(h.deps).provide({
        target: TARGET,
        docKey: "d1",
        token: live(),
      });
      expect(out).toBeDefined();
      expect("service" in (out ?? {})).toBe(false);
    });
  });
});
