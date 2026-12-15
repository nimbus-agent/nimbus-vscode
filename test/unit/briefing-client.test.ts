import { describe, expect, it, vi } from "vitest";
import {
  BRIEFING_METHODS,
  BRIEFING_UNSUPPORTED,
  classifyBriefingError,
  latchedBriefing,
} from "../../src/briefing/client.js";
import type { Logger } from "../../src/logging.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";

const log = (): Logger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const rpc = (code: number, message: string): Error => Object.assign(new Error(message), { code });

describe("classifyBriefingError", () => {
  it("latches all four methods on a single -32601", () => {
    const latch = createUnsupportedLatch();
    const l = log();
    const r = classifyBriefingError(rpc(-32601, "Method not found"), latch, l);
    expect(l.info).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ kind: "unsupported", message: BRIEFING_UNSUPPORTED });
    for (const m of BRIEFING_METHODS) expect(latch.get(m)).toBe(BRIEFING_UNSUPPORTED);
    expect(latchedBriefing(latch)).toBe(BRIEFING_UNSUPPORTED);
  });
  it("maps ERR_BRIEFING_NOT_FOUND to notFound and logs it", () => {
    const latch = createUnsupportedLatch();
    const l = log();
    const r = classifyBriefingError(
      rpc(-32602, 'ERR_BRIEFING_NOT_FOUND: no briefing run "x"'),
      latch,
      l,
    );
    expect(r).toEqual({ kind: "notFound" });
    expect(latchedBriefing(latch)).toBeUndefined();
    expect(l.info).toHaveBeenCalledWith(
      'briefing: run not found: ERR_BRIEFING_NOT_FOUND: no briefing run "x"',
    );
  });
  it("maps the token on any code", () => {
    const r = classifyBriefingError(
      rpc(-32000, "ERR_BRIEFING_NOT_FOUND: gone"),
      createUnsupportedLatch(),
      log(),
    );
    expect(r.kind).toBe("notFound");
  });
  it("matches the token before the code: -32601 with the token is notFound, latching nothing", () => {
    const latch = createUnsupportedLatch();
    const r = classifyBriefingError(rpc(-32601, "ERR_BRIEFING_NOT_FOUND: x"), latch, log());
    expect(r).toEqual({ kind: "notFound" });
    expect(latchedBriefing(latch)).toBeUndefined();
  });
  it("maps anything else to failed and latches nothing", () => {
    const latch = createUnsupportedLatch();
    const l = log();
    const r = classifyBriefingError(rpc(-32000, "boom"), latch, l);
    expect(r).toEqual({ kind: "failed", message: "boom" });
    expect(l.info).not.toHaveBeenCalled();
    expect(l.debug).not.toHaveBeenCalled();
    expect(l.warn).not.toHaveBeenCalled();
    expect(latchedBriefing(latch)).toBeUndefined();
  });
});

describe("the seam", () => {
  it("names exactly four read methods and never runNow", () => {
    expect([...BRIEFING_METHODS]).toEqual([
      "briefing.latest",
      "briefing.list",
      "briefing.get",
      "briefing.status",
    ]);
  });
});
