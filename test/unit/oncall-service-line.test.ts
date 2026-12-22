import type { OncallNowResult, OncallShiftView } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { OncallRead } from "../../src/oncall/now-cache.js";
import {
  classifyMatch,
  NAME_HIDDEN,
  oncallServiceLine,
  shiftName,
} from "../../src/oncall/service-line.js";

const NOW = new Date(2026, 11, 20, 12, 0).getTime();
const AT_18 = new Date(2026, 11, 20, 18, 0).getTime();
const AT_20 = new Date(2026, 11, 20, 20, 0).getTime();

const shift = (over: Partial<OncallShiftView> = {}): OncallShiftView => ({
  source: "pagerduty",
  userName: "Dana",
  userEmail: "dana-secret@corp.io",
  policyName: null,
  scheduleName: null,
  level: 1,
  startMs: NOW - 3_600_000,
  endMs: AT_18,
  isMe: false,
  serviceNames: [],
  serviceIds: [],
  ...over,
});

const res = (over: Partial<OncallNowResult> = {}): OncallNowResult => ({
  status: "ok",
  asOfMs: NOW,
  query: "pay",
  resolvedVia: "binding",
  youAreOnCall: false,
  sources: [{ source: "pagerduty", oldestFetchedMs: NOW, stale: false }],
  shifts: [shift()],
  next: [],
  known: [],
  gaps: [],
  ...over,
});

const ok = (r: OncallNowResult): OncallRead => ({ kind: "ok", result: r, at: NOW });

describe("classifyMatch", () => {
  it("binding and service_id are exact", () => {
    expect(classifyMatch(res({ resolvedVia: "binding" }), "pay")).toEqual({ kind: "exact" });
    expect(classifyMatch(res({ resolvedVia: "service_id" }), "pay")).toEqual({ kind: "exact" });
  });

  it("service_name equal to the term is exact, case and space ignored", () => {
    const r = res({ resolvedVia: "service_name", shifts: [shift({ serviceNames: [" PAY "] })] });
    expect(classifyMatch(r, "pay")).toEqual({ kind: "exact" });
  });

  it("service_name containing the term is loose, with the name", () => {
    const r = res({
      resolvedVia: "service_name",
      shifts: [shift({ serviceNames: ["payments-api"] })],
    });
    expect(classifyMatch(r, "pay")).toEqual({
      kind: "loose",
      what: "service",
      name: "payments-api",
    });
  });

  it("schedule_or_policy: equal schedule exact, containing schedule or policy loose", () => {
    const exact = res({
      resolvedVia: "schedule_or_policy",
      shifts: [shift({ scheduleName: "Pay" })],
    });
    expect(classifyMatch(exact, "pay")).toEqual({ kind: "exact" });
    const sched = res({
      resolvedVia: "schedule_or_policy",
      shifts: [shift({ scheduleName: "Payroll primary" })],
    });
    expect(classifyMatch(sched, "pay")).toEqual({
      kind: "loose",
      what: "schedule",
      name: "Payroll primary",
    });
    const pol = res({
      resolvedVia: "schedule_or_policy",
      shifts: [shift({ policyName: "Payroll escalation" })],
    });
    expect(classifyMatch(pol, "pay")).toEqual({
      kind: "loose",
      what: "policy",
      name: "Payroll escalation",
    });
  });

  it("a containing name found only in next is still loose with that name", () => {
    const r = res({
      resolvedVia: "schedule_or_policy",
      shifts: [],
      next: [shift({ scheduleName: "Payroll primary" })],
    });
    expect(classifyMatch(r, "pay")).toEqual({
      kind: "loose",
      what: "schedule",
      name: "Payroll primary",
    });
  });

  it("no matching name anywhere is loose with no name, never exact", () => {
    expect(classifyMatch(res({ resolvedVia: "service_name", shifts: [] }), "pay")).toEqual({
      kind: "loose",
      what: "service",
      name: undefined,
    });
    expect(classifyMatch(res({ resolvedVia: "schedule_or_policy", shifts: [] }), "pay")).toEqual({
      kind: "loose",
      what: "schedule",
      name: undefined,
    });
  });

  it("null or unknown resolvedVia is loose with no name", () => {
    expect(classifyMatch(res({ resolvedVia: null }), "pay")).toMatchObject({
      kind: "loose",
      name: undefined,
    });
    expect(classifyMatch(res({ resolvedVia: "telepathy" }), "pay")).toMatchObject({
      kind: "loose",
      name: undefined,
    });
  });
});

describe("shiftName", () => {
  it("you, hidden addresses, blank names, clamped names", () => {
    expect(shiftName({ userName: "x@y.io", isMe: true })).toBe("you");
    expect(shiftName({ userName: "dana@x.io", isMe: false })).toBe(NAME_HIDDEN);
    expect(shiftName({ userName: "dana @ x.io", isMe: false })).toBe(NAME_HIDDEN);
    expect(shiftName({ userName: "dana\u200b@x.io", isMe: false })).toBe(NAME_HIDDEN);
    expect(shiftName({ userName: "", isMe: false })).toBe(NAME_HIDDEN);
    expect(shiftName({ userName: "  ", isMe: false })).toBe(NAME_HIDDEN);
    const long = shiftName({ userName: `a\nb${"c".repeat(300)}`, isMe: false });
    expect(long).not.toContain("\n");
    expect(long).toHaveLength(61);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("oncallServiceLine", () => {
  it("ok, exact: names, until, next", () => {
    const r = res({ next: [shift({ userName: "Lee", startMs: AT_18, endMs: null })] });
    expect(oncallServiceLine(ok(r), "pay", NOW)).toEqual({
      label: "On call: Dana (until 18:00)",
      detail: "next: Lee",
      iconId: "bell",
    });
  });

  it("next is you, or hidden", () => {
    const me = res({ next: [shift({ isMe: true })] });
    expect(oncallServiceLine(ok(me), "pay", NOW)?.detail).toBe("next: you");
    const hidden = res({ next: [shift({ userName: "lee@x.io" })] });
    expect(oncallServiceLine(ok(hidden), "pay", NOW)?.detail).toBe(`next: ${NAME_HIDDEN}`);
  });

  it("ok with no shifts listed", () => {
    expect(oncallServiceLine(ok(res({ shifts: [], youAreOnCall: true })), "pay", NOW)?.label).toBe(
      "On call: you",
    );
    expect(oncallServiceLine(ok(res({ shifts: [] })), "pay", NOW)?.label).toBe(
      "On call: no shift listed",
    );
  });

  it("at most two names then +N, duplicates collapsed, earliest end", () => {
    const r = res({
      shifts: [
        shift({ userName: "A", endMs: AT_20 }),
        shift({ userName: "B", endMs: AT_18 }),
        shift({ userName: "A", endMs: AT_20 }),
        shift({ userName: "C", endMs: null }),
      ],
    });
    expect(oncallServiceLine(ok(r), "pay", NOW)?.label).toBe("On call: A, B +1 (until 18:00)");
  });

  it("hidden people are counted, not collapsed into one", () => {
    const r = res({
      shifts: [
        shift({ userName: "a@x.io", endMs: null }),
        shift({ userName: "b@x.io", endMs: null }),
        shift({ userName: "Dana", endMs: null }),
      ],
    });
    expect(oncallServiceLine(ok(r), "pay", NOW)?.label).toBe(
      "On call: Dana, 2 people (names not shown)",
    );
    const one = res({ shifts: [shift({ userName: "a@x.io", endMs: null })] });
    expect(oncallServiceLine(ok(one), "pay", NOW)?.label).toBe(`On call: ${NAME_HIDDEN}`);
  });

  it("the +N suffix counts every hidden person it leaves out", () => {
    const r = res({
      shifts: ["A", "B", "c@example.com", "d@example.com"].map((userName) =>
        shift({ userName, endMs: null }),
      ),
    });
    expect(oncallServiceLine(ok(r), "pay", NOW)?.label).toBe("On call: A, B +2");
  });

  it("no end time: no until", () => {
    const r = res({ shifts: [shift({ endMs: null })] });
    expect(oncallServiceLine(ok(r), "pay", NOW)?.label).toBe("On call: Dana");
  });

  it("a loose match is labelled with what it matched", () => {
    const r = res({
      resolvedVia: "schedule_or_policy",
      shifts: [shift({ scheduleName: "Payroll primary" })],
    });
    expect(oncallServiceLine(ok(r), "pay", NOW)?.label).toBe(
      'On call (schedule "Payroll primary"): Dana (until 18:00)',
    );
    const nameless = res({ resolvedVia: null });
    expect(oncallServiceLine(ok(nameless), "pay", NOW)?.label).toBe(
      "On call (loose match): Dana (until 18:00)",
    );
  });

  it("a long multi-line loose name comes out one line, clamped", () => {
    const name = `Pay\n${"x".repeat(300)}`;
    const r = res({ resolvedVia: "schedule_or_policy", shifts: [shift({ scheduleName: name })] });
    const label = oncallServiceLine(ok(r), "pay", NOW)?.label ?? "";
    expect(label).not.toContain("\n");
    expect(label.length).toBeLessThan(120);
  });

  it("stale source adds a note to the detail", () => {
    const stale = [{ source: "pagerduty", oldestFetchedMs: NOW, stale: true }];
    const withNext = res({ sources: stale, next: [shift({ userName: "Lee" })] });
    expect(oncallServiceLine(ok(withNext), "pay", NOW)?.detail).toBe(
      "next: Lee · schedule data may be old",
    );
    expect(oncallServiceLine(ok(res({ sources: stale })), "pay", NOW)?.detail).toBe(
      "schedule data may be old",
    );
  });

  it("none_on_call", () => {
    expect(oncallServiceLine(ok(res({ status: "none_on_call", shifts: [] })), "pay", NOW)).toEqual({
      label: "Nobody on call for pay",
      iconId: "warning",
    });
  });

  it("none_on_call keeps next, stale and a loose match in the detail", () => {
    const r = res({
      status: "none_on_call",
      resolvedVia: "schedule_or_policy",
      shifts: [],
      next: [shift({ userName: "Lee", scheduleName: "Payroll primary" })],
      sources: [{ source: "pagerduty", oldestFetchedMs: NOW, stale: true }],
    });
    expect(oncallServiceLine(ok(r), "pay", NOW)).toEqual({
      label: "Nobody on call for pay",
      detail: 'matched schedule "Payroll primary" · next: Lee · schedule data may be old',
      iconId: "warning",
    });
  });

  it("no_match", () => {
    expect(oncallServiceLine(ok(res({ status: "no_match", shifts: [] })), "pay", NOW)).toEqual({
      label: "No rotation matched to pay",
      iconId: "bell",
    });
  });

  it("no row for no_data, unsupported, disconnected, unknown status, -32602", () => {
    expect(oncallServiceLine(ok(res({ status: "no_data" })), "pay", NOW)).toBeUndefined();
    expect(oncallServiceLine(ok(res({ status: "weird" })), "pay", NOW)).toBeUndefined();
    expect(oncallServiceLine({ kind: "unsupported", message: "x" }, "pay", NOW)).toBeUndefined();
    expect(oncallServiceLine({ kind: "disconnected" }, "pay", NOW)).toBeUndefined();
    expect(
      oncallServiceLine({ kind: "failed", message: "bad", code: -32602 }, "pay", NOW),
    ).toBeUndefined();
  });

  it("other failures", () => {
    expect(
      oncallServiceLine({ kind: "failed", message: "boom", code: undefined }, "pay", NOW),
    ).toEqual({ label: "Couldn't read who is on call", iconId: "error", failed: true });
  });

  it("never shows a userEmail", () => {
    const r = res({ next: [shift()], status: "ok" });
    const line = oncallServiceLine(ok(r), "pay", NOW);
    expect(JSON.stringify(line)).not.toContain("dana-secret@corp.io");
  });
});
