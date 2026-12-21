import type { WorkflowScheduleEntry } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  isRunId,
  renderSchedules,
  scheduleDescription,
  scheduleIcon,
  scheduleLabel,
  scheduleTooltip,
} from "../../src/workflows/schedules.js";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const H = 3_600_000;

function entry(over: Partial<WorkflowScheduleEntry> = {}): WorkflowScheduleEntry {
  return {
    name: "weekly",
    schedule: "0 8 * * 1",
    timezone: "Europe/Berlin",
    nextFireAt: NOW + 3 * H,
    lastFireAt: NOW - 24 * H,
    lastRunStatus: "completed",
    blockedRunId: null,
    blockedStepLabel: null,
    ...over,
  };
}

describe("isRunId", () => {
  it("letters, digits, _ and -, not starting with -", () => {
    expect(isRunId("run_1-a")).toBe(true);
    expect(isRunId("-rm")).toBe(false);
    expect(isRunId("a b")).toBe(false);
    expect(isRunId("")).toBe(false);
    expect(isRunId("a".repeat(129))).toBe(false);
  });
});

describe("schedule rows", () => {
  it("next fire, due now, not due", () => {
    expect(scheduleDescription(entry(), NOW)).toMatch(/^next /);
    expect(scheduleDescription(entry({ nextFireAt: NOW - H }), NOW)).toBe("due now");
    expect(scheduleDescription(entry({ nextFireAt: null }), NOW)).toBe("not due");
  });

  it("a blocked run says it waits for you, at its step when known, with a warning icon", () => {
    const blocked = entry({ blockedRunId: "run_1", blockedStepLabel: "post" });
    expect(scheduleDescription(blocked, NOW)).toBe("waiting for you at post");
    expect(scheduleDescription(entry({ blockedRunId: "run_1" }), NOW)).toBe("waiting for you");
    expect(scheduleIcon(blocked)).toBe("warning");
    expect(scheduleIcon(entry())).not.toBe("warning");
  });

  it("label and tooltip are plain, one line each", () => {
    const e = entry({ name: "a $(alert)\nb", schedule: "0 8 * * 1", lastRunStatus: "failed" });
    expect(scheduleLabel(e)).not.toContain("\n");
    const tip = scheduleTooltip(e, NOW);
    expect(tip).toContain("0 8 * * 1");
    expect(tip).toContain("Europe/Berlin");
    expect(tip).toContain("failed");
  });
});

describe("renderSchedules", () => {
  it("each schedule with its expression, zone, fires and status", () => {
    const out = renderSchedules(
      [entry(), entry({ name: "daily", lastFireAt: null, lastRunStatus: null })],
      NOW,
    );
    expect(out).toContain("## weekly");
    expect(out).toContain("`0 8 * * 1`");
    expect(out).toContain("`Europe/Berlin`");
    expect(out).toContain("never");
    expect(out).toContain("## daily");
  });

  it("a run status reads as words, in the tab and the tooltip", () => {
    const e = entry({ lastRunStatus: "blocked_on_approval" });
    expect(renderSchedules([e], NOW)).toContain("**Last run:** blocked on approval");
    expect(scheduleTooltip(e, NOW)).toContain("last run blocked on approval");
  });

  it("a blocked run gets the resume line only for a safe run id", () => {
    const ok = renderSchedules([entry({ blockedRunId: "run_1", blockedStepLabel: "post" })], NOW);
    expect(ok).toContain("nimbus workflow resume run_1");
    expect(ok).toContain("post");
    const bad = renderSchedules([entry({ blockedRunId: "--yes" })], NOW);
    expect(bad).not.toContain("nimbus workflow resume");
    expect(bad).toContain("nimbus workflow list");
  });

  it("names and labels cannot add Markdown", () => {
    const out = renderSchedules(
      [entry({ name: "# x [l](http://e)", blockedRunId: "r", blockedStepLabel: "*s*" })],
      NOW,
    );
    expect(out).not.toContain("[l](http://e)");
    expect(out).not.toContain(" *s* ");
  });
});
