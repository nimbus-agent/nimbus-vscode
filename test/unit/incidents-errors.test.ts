import { describe, expect, test, vi } from "vitest";
import {
  classifyIncidentError,
  INCIDENT_METHODS,
  INCIDENTS_FORBIDDEN,
  INCIDENTS_UNSUPPORTED,
  latchedIncident,
  TIMELINE_NOT_FOUND,
} from "../../src/incidents/errors.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";

const rpc = (code: number, message: string) => Object.assign(new Error(message), { code });
const logger = () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() });

describe("classifyIncidentError", () => {
  test("-32601 is unsupported and latched under that method only", () => {
    const latch = createUnsupportedLatch();
    const f = classifyIncidentError(
      rpc(-32601, "Method not found"),
      "incident.list",
      latch,
      logger(),
    );
    expect(f).toEqual({ kind: "unsupported", message: INCIDENTS_UNSUPPORTED });
    expect(latchedIncident("incident.list", latch)).toBe(INCIDENTS_UNSUPPORTED);
    expect(latchedIncident("incident.get", latch)).toBeUndefined();
  });

  test("forbidden client latches all four methods", () => {
    const latch = createUnsupportedLatch();
    const f = classifyIncidentError(
      rpc(-32000, "ERR_INCIDENT_FORBIDDEN_CLIENT: no"),
      "incident.get",
      latch,
      logger(),
    );
    expect(f).toEqual({ kind: "unsupported", message: INCIDENTS_FORBIDDEN });
    for (const m of INCIDENT_METHODS) expect(latchedIncident(m, latch)).toBe(INCIDENTS_FORBIDDEN);
  });

  test("an unrecognised -32000 is failed and latches nothing", () => {
    const latch = createUnsupportedLatch();
    const f = classifyIncidentError(rpc(-32000, "boom"), "incident.list", latch, logger());
    expect(f).toEqual({ kind: "failed", message: "boom" });
    for (const m of INCIDENT_METHODS) expect(latchedIncident(m, latch)).toBeUndefined();
  });

  test("-32602 not found maps to the timeline message", () => {
    const f = classifyIncidentError(
      rpc(-32602, "ERR_INCIDENT_NOT_FOUND: x"),
      "incident.timeline",
      createUnsupportedLatch(),
      logger(),
    );
    expect(f).toEqual({ kind: "notFound", message: TIMELINE_NOT_FOUND });
  });

  test("other -32602 (incl. ambiguous) is invalid with the one-line message", () => {
    const f = classifyIncidentError(
      rpc(-32602, "ERR_INCIDENT_AMBIGUOUS: two\nmatches"),
      "incident.get",
      createUnsupportedLatch(),
      logger(),
    );
    expect(f).toEqual({ kind: "invalid", message: "ERR_INCIDENT_AMBIGUOUS: two matches" });
  });

  test("anything else is failed with the message", () => {
    const f = classifyIncidentError(
      new Error("socket closed"),
      "incident.findings",
      createUnsupportedLatch(),
      logger(),
    );
    expect(f).toEqual({ kind: "failed", message: "socket closed" });
  });

  test("a failed message is one line, control characters removed", () => {
    const f = classifyIncidentError(
      new Error("bad\nthing\u0007here"),
      "incident.list",
      createUnsupportedLatch(),
      logger(),
    );
    expect(f).toEqual({ kind: "failed", message: "bad thing here" });
  });

  test("invalid and not-found logs carry the token, not the message", () => {
    const log = logger();
    classifyIncidentError(
      rpc(-32602, "ERR_INCIDENT_AMBIGUOUS: item-123, item-456"),
      "incident.get",
      createUnsupportedLatch(),
      log,
    );
    const logged = log.debug.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("ERR_INCIDENT_AMBIGUOUS");
    expect(logged).not.toContain("item-123");
  });
});
