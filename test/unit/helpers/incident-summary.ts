// One row of the incident list, assembled a few minutes before a fixed "now".
import type { IncidentSummary } from "@nimbus-dev/client";

export const NOW = Date.parse("2026-12-15T12:00:00Z");

export function sum(over: Partial<IncidentSummary> & { id: string }): IncidentSummary {
  return {
    triggerItemId: `t-${over.id}`,
    triggerService: "pagerduty",
    service: "pay",
    title: `Title ${over.id}`,
    severity: "high",
    status: "open",
    openedAtMs: NOW - 3_600_000,
    version: 1,
    assembledAtMs: NOW - 120_000,
    checkedAtMs: NOW - 60_000,
    ...over,
  };
}
