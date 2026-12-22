import type { OncallBrief } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";

import { renderOncall } from "../../src/briefs/render-oncall.js";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const tab = (brief: unknown): string => renderOncall(brief as OncallBrief, NOW, (u) => u);

describe("an on-call brief with little in it", () => {
  test("an empty object renders the headings and no invented facts", () => {
    const out = tab({});
    expect(out).toContain("PagerDuty's last sync time is unknown.");
    expect(out).toContain("**(untitled incident)**");
    expect(out).toContain("opened unknown");
    expect(out).toContain("carries no PagerDuty service id");
    expect(out).toContain("No chat about this service");
    expect(out).not.toContain("assigned to");
    expect(out).not.toContain("## Earlier incidents");
  });

  test.each([
    ["no_sync_record", "has never been scheduled to sync"],
    ["never_synced", "has not finished a sync yet"],
  ])("sync freshness %s", (reason, text) => {
    expect(tab({ syncFreshness: { reason } })).toContain(text);
  });

  test.each([
    ["ok", "Someone is on call for this service."],
    ["none_on_call", "Nobody is on call for this service now"],
    ["no_data", "No on-call schedule is indexed."],
    ["no_match", "No indexed schedule covers this service."],
    ["something-new", "Status: something-new."],
    [7, "Status: unknown."],
  ])("who is on call, status %s", (status, text) => {
    expect(tab({ onCallNow: { status } })).toContain(text);
  });

  test("an unbound incident service and a cut list are said", () => {
    const out = tab({
      binding: { pagerdutyServiceId: "P1" },
      truncatedCount: 1,
      deployment: null,
    });
    expect(out).toContain("No configured Nimbus service claims PagerDuty service");
    expect(out).toContain("1 more entry was cut for length.");
  });

  test("bare deploy, change, run, message and earlier incident entries", () => {
    const out = tab({
      binding: { pagerdutyServiceId: "P1", nimbusServiceId: "api" },
      deployment: {},
      change: { additions: 1, changedFiles: 1 },
      ciRun: {},
      messages: [{}],
      priorIncidents: [{ closed: true }, {}],
      truncatedCount: 2,
    });
    expect(out).toContain("**(untitled deployment)**");
    expect(out).toContain("+1, 1 file");
    expect(out).toContain("**(untitled run)**");
    expect(out).toContain("1 shown.");
    expect(out).toContain("· closed");
    expect(out).toContain("· still open");
    expect(out).toContain("2 listed.");
    expect(out).toContain("2 more entries were cut");
  });

  test("a bound service with no deploy says there was none", () => {
    const out = tab({ binding: { pagerdutyServiceId: "P1", nimbusServiceId: "api" } });
    expect(out).toContain("No deployment of this service started before the incident opened.");
  });
});
