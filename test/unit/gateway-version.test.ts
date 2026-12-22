import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createVersionGate,
  EDITOR_APPROVALS_VERSION,
  versionAtLeast,
} from "../../src/gateway-version.js";
import type { Logger } from "../../src/logging.js";

const log: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
} as unknown as Logger;

function reader(answer: () => Promise<{ version: string }>) {
  const r = {
    calls: 0,
    diagGetVersion: () => {
      r.calls++;
      return answer();
    },
  };
  return r;
}

describe("versionAtLeast", () => {
  test("x.y.z at or above the floor", () => {
    for (const v of ["12.13.0", "12.14.1", "13.0.0"])
      expect(versionAtLeast(v, "12.13.0"), v).toBe(true);
  });
  test("older, prerelease and unparsable count as older", () => {
    for (const v of ["12.12.9", "12.13.0-dev", "v12.13.0", "", "12.13", "12.13.0.1"]) {
      expect(versionAtLeast(v, "12.13.0"), v).toBe(false);
    }
  });
  test("the floor is 12.13.0", () => {
    expect(EDITOR_APPROVALS_VERSION).toBe("12.13.0");
  });
});

describe("createVersionGate", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("one read per client, a second client reads again", async () => {
    const gate = createVersionGate({ timeoutMs: 3000, log });
    const a = reader(() => Promise.resolve({ version: "12.13.0" }));
    const b = reader(() => Promise.resolve({ version: "12.12.0" }));
    expect(await gate.atLeast(a, "12.13.0")).toBe(true);
    expect(await gate.atLeast(a, "12.13.0")).toBe(true);
    expect(await gate.atLeast(b, "12.13.0")).toBe(false);
    expect(a.calls).toBe(1);
    expect(b.calls).toBe(1);
  });

  test("a failed read is false and is not cached", async () => {
    const gate = createVersionGate({ timeoutMs: 3000, log });
    let fail = true;
    const a = reader(() =>
      fail ? Promise.reject(new Error("x")) : Promise.resolve({ version: "12.13.0" }),
    );
    expect(await gate.atLeast(a, "12.13.0")).toBe(false);
    fail = false;
    expect(await gate.atLeast(a, "12.13.0")).toBe(true);
    expect(a.calls).toBe(2);
  });

  test("a read that never settles is false after the timeout, and its late rejection is harmless", async () => {
    vi.useFakeTimers();
    const gate = createVersionGate({ timeoutMs: 3000, log });
    let rejectLate: (e: Error) => void = () => {};
    const a = reader(
      () =>
        new Promise((_r, rej) => {
          rejectLate = rej;
        }),
    );
    const p = gate.atLeast(a, "12.13.0");
    await vi.advanceTimersByTimeAsync(3000);
    expect(await p).toBe(false);
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    rejectLate(new Error("late"));
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  test("a late failure of an earlier attempt does not evict a newer good read", async () => {
    vi.useFakeTimers();
    const gate = createVersionGate({ timeoutMs: 3000, log });
    let rejectFirst: (e: Error) => void = () => {};
    let n = 0;
    const a = reader(() => {
      n++;
      return n === 1
        ? new Promise((_r, rej) => {
            rejectFirst = rej;
          })
        : Promise.resolve({ version: "12.13.0" });
    });
    const first = gate.atLeast(a, "12.13.0");
    await vi.advanceTimersByTimeAsync(3000);
    expect(await first).toBe(false);
    expect(await gate.atLeast(a, "12.13.0")).toBe(true);
    rejectFirst(new Error("late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(await gate.atLeast(a, "12.13.0")).toBe(true);
    expect(a.calls).toBe(2);
  });

  test("a slow read on one client does not change another client's answer", async () => {
    const gate = createVersionGate({ timeoutMs: 3000, log });
    let resolveA: (v: { version: string }) => void = () => {};
    const a = reader(
      () =>
        new Promise((r) => {
          resolveA = r;
        }),
    );
    const b = reader(() => Promise.resolve({ version: "12.12.0" }));
    const pa = gate.atLeast(a, "12.13.0");
    expect(await gate.atLeast(b, "12.13.0")).toBe(false);
    resolveA({ version: "12.13.0" });
    expect(await pa).toBe(true);
    expect(await gate.atLeast(b, "12.13.0")).toBe(false);
  });
});
