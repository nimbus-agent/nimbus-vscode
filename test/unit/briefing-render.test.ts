import type { BriefingRun, BriefingStatusResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  briefingTitle,
  lastRunSucceeded,
  noRunMessage,
  RUN_NOW_NOTE,
  renderBriefing,
} from "../../src/briefing/render.js";
import { formatLocalDateTime, formatWallTime } from "../../src/sidebar/relative-time.js";

const NOW = new Date(2026, 11, 15, 10, 0, 0).getTime();
const TODAY = new Date(2026, 11, 15, 7, 30, 0).getTime();
const YESTERDAY = new Date(2026, 11, 14, 7, 30, 0).getTime();

const counts = {
  meetings: 0,
  onCallShifts: 2,
  incidents: 1,
  reviews: 3,
  ticketsDue: 4,
  unreadMail: 5,
  unreadChat: 6,
  staleFlags: 7,
};

function run(over: Record<string, unknown> = {}): BriefingRun {
  return {
    id: "br_1",
    firedAt: TODAY,
    firedBy: "schedule",
    status: "ok",
    headline: "A busy day",
    counts,
    toastOutcome: null,
    slotAt: null,
    errorMsg: null,
    markdown: "# Today\n- thing",
    ...over,
  } as BriefingRun;
}

function status(over: Record<string, unknown> = {}): BriefingStatusResult {
  return {
    enabled: true,
    schedule: "07:30",
    tz: "UTC",
    sections: [],
    retentionDays: 30,
    nextFireMs: null,
    lastRun: null,
    deadlines: {
      enabled: false,
      leadHours: 0,
      quietHours: 0,
      lastScanMs: null,
      lastCandidateCount: null,
      lastNoticeCount: null,
    },
    sources: [],
    toastDelivers: true,
    demo: false,
    ...over,
  } as BriefingStatusResult;
}

const opts = { now: NOW, laterRunLine: true };

describe("renderBriefing header", () => {
  it("has the title, source, headline, counts in order with zeros kept, and the sentence", () => {
    const md = renderBriefing(run(), undefined, opts);
    expect(md.startsWith("# Morning briefing\n")).toBe(true);
    expect(md).toContain("· by schedule");
    expect(md).toContain("A busy day");
    expect(md).toContain(
      "0 meetings · 2 on-call shifts · 1 incidents · 3 reviews · 4 tickets due · 5 unread mail · 6 unread chat · 7 stale flags",
    );
    expect(md).toContain(
      "Built from the local index, as of each source's last sync, without a model.",
    );
  });
  it("says run by hand, and escapes an unknown firedBy", () => {
    expect(renderBriefing(run({ firedBy: "manual" }), undefined, opts)).toContain("· run by hand");
    const md = renderBriefing(run({ firedBy: "*evil*" }), undefined, opts);
    expect(md).toContain("\\*evil\\*");
  });
  it("omits counts when null and reads a missing count as unknown", () => {
    expect(renderBriefing(run({ counts: null }), undefined, opts)).not.toContain("meetings");
    const md = renderBriefing(
      run({ counts: { ...counts, meetings: "x", reviews: undefined } }),
      undefined,
      opts,
    );
    expect(md).toContain("unknown meetings");
    expect(md).toContain("unknown reviews");
    expect(md).toContain("2 on-call shifts");
  });
  it("never throws on odd shapes", () => {
    expect(() =>
      renderBriefing(
        run({ headline: 5, counts: 7, markdown: 9, firedBy: null }),
        status({ lastRun: 3 }),
        opts,
      ),
    ).not.toThrow();
  });
});

describe("renderBriefing freshness", () => {
  it("notes a run from yesterday, not today's", () => {
    const md = renderBriefing(run({ firedAt: YESTERDAY }), undefined, opts);
    expect(md).toContain(`This briefing is from ${formatLocalDateTime(YESTERDAY)}, not today.`);
    expect(renderBriefing(run(), undefined, opts)).not.toContain("not today");
  });
  it("names a later failed run only when asked", () => {
    const later = new Date(2026, 11, 15, 8, 0, 0).getTime();
    const s = status({
      lastRun: { ...run(), id: "br_2", firedAt: later, status: "failed", errorMsg: "boom" },
    });
    expect(renderBriefing(run(), s, opts)).toContain("A later run, 2h ago, failed: boom.");
    expect(renderBriefing(run(), s, { now: NOW, laterRunLine: false })).not.toContain("later run");
  });
  it("omits the later-run line when ok or earlier", () => {
    const later = new Date(2026, 11, 15, 8, 0, 0).getTime();
    const ok = status({ lastRun: { ...run(), firedAt: later, status: "ok" } });
    expect(renderBriefing(run(), ok, opts)).not.toContain("later run");
    const earlier = status({
      lastRun: { ...run(), firedAt: TODAY - 1000, status: "failed", errorMsg: "x" },
    });
    expect(renderBriefing(run(), earlier, opts)).not.toContain("later run");
  });
  it("drops the colon part for a null or blank errorMsg and escapes the status", () => {
    const later = new Date(2026, 11, 15, 8, 0, 0).getTime();
    for (const errorMsg of [null, "   "]) {
      const s = status({ lastRun: { ...run(), firedAt: later, status: "failed", errorMsg } });
      expect(renderBriefing(run(), s, opts)).toContain("A later run, 2h ago, failed.");
    }
    const odd = status({ lastRun: { ...run(), firedAt: later, status: "a*b", errorMsg: null } });
    expect(renderBriefing(run(), odd, opts)).toContain("a\\*b.");
  });
  it("says when the next is due, and nothing without status", () => {
    const next = new Date(2026, 11, 16, 7, 30, 0).getTime();
    expect(renderBriefing(run(), status({ nextFireMs: next }), opts)).toContain(
      `The next is due ${formatWallTime(NOW, next)}.`,
    );
    expect(renderBriefing(run(), undefined, opts)).not.toContain("The next is due");
  });
});

describe("renderBriefing body", () => {
  it("fences the markdown with a fence longer than any run inside", () => {
    const md = renderBriefing(run({ markdown: "a\n`````\nb" }), undefined, opts);
    expect(md).toContain("As the Gateway composed it:");
    expect(md).toContain("``````markdown\na\n`````\nb\n``````");
  });
  it("strips controls and cuts long text", () => {
    const md = renderBriefing(run({ markdown: "x\u202ey\u0000z" }), undefined, opts);
    expect(md).not.toContain("\u202e");
    expect(md).not.toContain("\u0000");
    const big = renderBriefing(run({ markdown: "a".repeat(70_000) }), undefined, opts);
    expect(big).toContain("… (cut)\n```");
  });
  it("says so when no text was stored", () => {
    expect(renderBriefing(run({ markdown: null }), undefined, opts)).toContain(
      "This run stored no text.",
    );
  });
  it("shows the run-now block and note", () => {
    const md = renderBriefing(run(), undefined, opts);
    expect(md).toContain("```sh\nnimbus briefing now\n```");
    expect(md).toContain(RUN_NOW_NOTE);
    expect(RUN_NOW_NOTE).toBe(
      "The editor does not run it: it composes a new briefing and may raise a desktop notification.",
    );
  });
});

describe("briefingTitle", () => {
  it("uses the local date stamp, else the bare title", () => {
    expect(briefingTitle(TODAY)).toBe("Morning briefing — 2026-12-15.md");
    expect(briefingTitle(Number.NaN)).toBe("Morning briefing.md");
  });
});

describe("noRunMessage", () => {
  it("says demo", () => {
    expect(noRunMessage(status({ demo: true }), NOW)).toBe(
      "This Gateway runs a demo index, which has no briefing schedule.",
    );
  });
  it("says off, in plain text", () => {
    const m = noRunMessage(status({ enabled: false }), NOW);
    expect(m).toContain("[briefing]");
    expect(m).toContain("nimbus briefing status");
    expect(m).not.toContain("`");
  });
  it("names a non-ok last run, clamped", () => {
    const at = new Date(2026, 11, 15, 8, 0, 0).getTime();
    const s = status({
      lastRun: { ...run(), firedAt: at, status: "skipped", errorMsg: "e".repeat(200) },
    });
    const m = noRunMessage(s, NOW);
    expect(m).toContain("No briefing has succeeded yet. The last run, 2h ago, skipped: ");
    expect(m).toContain(`${"e".repeat(80)}…`);
    expect(m).not.toContain("e".repeat(81));
    const blank = status({ lastRun: { ...run(), firedAt: at, status: "failed", errorMsg: null } });
    expect(noRunMessage(blank, NOW)).toBe(
      "No briefing has succeeded yet. The last run, 2h ago, failed.",
    );
  });
  it("says never run, with or without next", () => {
    const next = new Date(2026, 11, 16, 7, 30, 0).getTime();
    expect(noRunMessage(status({ nextFireMs: next }), NOW)).toBe(
      `No briefing has run yet. The next is due ${formatWallTime(NOW, next)}.`,
    );
    expect(noRunMessage(status(), NOW)).toBe("No briefing has run yet.");
    expect(noRunMessage(undefined, NOW)).toBe("No briefing has run yet.");
  });
});

describe("fix round 1", () => {
  const SENT = "sentinel@x.invalid";
  const later = new Date(2026, 11, 15, 8, 0, 0).getTime();
  it("never renders an e-mail from unknown keys", () => {
    const last = {
      ...run(),
      firedAt: later,
      status: "failed",
      errorMsg: "boom",
      canonicalEmail: SENT,
    };
    const s = status({ lastRun: last, canonicalEmail: SENT });
    const r = run({ canonicalEmail: SENT });
    expect(renderBriefing(r, s, opts)).not.toContain(SENT);
    expect(noRunMessage(s, NOW)).not.toContain(SENT);
  });
  it("clamps firedBy and status at 500 in the tab", () => {
    const md = renderBriefing(run({ firedBy: "f".repeat(300) }), undefined, opts);
    expect(md).toContain("f".repeat(300));
    const s = status({ lastRun: { ...run(), firedAt: later, status: "s".repeat(300) } });
    expect(renderBriefing(run(), s, opts)).toContain("s".repeat(300));
  });
  it("uses did not succeed for a missing or blank status word", () => {
    for (const st of [undefined, "  "]) {
      const l = { ...run(), firedAt: later, status: st, errorMsg: "boom" };
      expect(renderBriefing(run(), status({ lastRun: l }), opts)).toContain(
        "A later run, 2h ago, did not succeed: boom.",
      );
      expect(noRunMessage(status({ lastRun: l }), NOW)).toBe(
        "No briefing has succeeded yet. The last run, 2h ago, did not succeed: boom.",
      );
    }
  });
  it("does not say never run when the last run's time is invalid", () => {
    const l = { ...run(), firedAt: 9e15, status: "failed", errorMsg: null };
    expect(noRunMessage(status({ lastRun: l }), NOW)).toBe(
      "No briefing has succeeded yet. The last run, at an unknown time, failed.",
    );
  });
  it("guards invalid instants and blank text", () => {
    const l = { ...run(), firedAt: 9e15, status: "failed", errorMsg: "x" };
    expect(renderBriefing(run(), status({ lastRun: l }), opts)).not.toContain("later run");
    expect(renderBriefing(run({ markdown: "  \n " }), undefined, opts)).toContain(
      "This run stored no text.",
    );
    const blank = status({
      lastRun: { ...run(), firedAt: later, status: "failed", errorMsg: "   " },
    });
    expect(noRunMessage(blank, NOW)).toBe(
      "No briefing has succeeded yet. The last run, 2h ago, failed.",
    );
  });
});

describe("PR #190 review: a recorded success with no briefing", () => {
  it("does not say no briefing has run when the status records a successful run", () => {
    const at = new Date(2026, 11, 15, 7, 30, 0).getTime();
    const s = status({ lastRun: { ...run(), firedAt: at, status: "ok" } });
    expect(lastRunSucceeded(s)).toBe(true);
    const m = noRunMessage(s, NOW);
    expect(m).not.toContain("has run yet");
    expect(m).toBe(
      "The last run, 2h ago, succeeded, but the Gateway sent no briefing for it. Run the command again.",
    );
    const odd = status({ lastRun: { ...run(), firedAt: 9e15, status: "ok" } });
    expect(noRunMessage(odd, NOW)).toBe(
      "The last run, at an unknown time, succeeded, but the Gateway sent no briefing for it. Run the command again.",
    );
  });
  it("reads only a record whose status is ok as a success", () => {
    expect(lastRunSucceeded(undefined)).toBe(false);
    expect(lastRunSucceeded(status())).toBe(false);
    expect(lastRunSucceeded(status({ lastRun: { ...run(), status: "failed" } }))).toBe(false);
    expect(lastRunSucceeded(status({ lastRun: 3 }))).toBe(false);
  });
});

describe("PR #190 review: the selected run's own status", () => {
  const header = (md: string): string[] => md.split("\n").slice(0, 6);
  it("names a non-ok run's status and error just under the header", () => {
    const md = renderBriefing(
      run({ status: "failed", errorMsg: "the calendar timed out" }),
      undefined,
      { now: NOW, laterRunLine: false },
    );
    expect(header(md)).toEqual([
      "# Morning briefing",
      "",
      expect.stringContaining("· by schedule"),
      "",
      "This run failed: the calendar timed out.",
      "",
    ]);
  });
  it("leaves the error out when null or blank, and escapes and clamps both at 500", () => {
    for (const errorMsg of [null, "  \n "]) {
      const md = renderBriefing(run({ status: "skipped", errorMsg }), undefined, opts);
      expect(md).toContain("\nThis run skipped.\n");
    }
    const md = renderBriefing(
      run({ status: "a*b", errorMsg: `*x*${"e".repeat(600)}` }),
      undefined,
      opts,
    );
    expect(md).toContain("This run a\\*b: \\*x\\*");
    expect(md).toContain(`${"e".repeat(400)}`);
    expect(md).not.toContain("e".repeat(500));
  });
  it("uses did not succeed for a missing or blank status word", () => {
    for (const st of [undefined, "  "]) {
      expect(renderBriefing(run({ status: st, errorMsg: "boom" }), undefined, opts)).toContain(
        "This run did not succeed: boom.",
      );
    }
  });
  it("adds nothing for an ok run, and stays apart from the later-run line", () => {
    expect(renderBriefing(run(), undefined, opts)).not.toContain("This run ");
    const later = new Date(2026, 11, 15, 8, 0, 0).getTime();
    const s = status({
      lastRun: { ...run(), id: "br_2", firedAt: later, status: "failed", errorMsg: "late" },
    });
    const md = renderBriefing(run({ status: "skipped", errorMsg: "early" }), s, opts);
    expect(md).toContain("This run skipped: early.");
    expect(md).toContain("A later run, 2h ago, failed: late.");
  });
});
