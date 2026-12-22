import type { IncidentProposalsResult } from "@nimbus-dev/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readProposals } from "../../src/incidents/proposals-client.js";

const RESULT = {
  recordId: "inc_0123456789abcdef",
  version: 1,
  advisory: false,
  proposals: [],
  unavailable: [],
  derived: [],
} as IncidentProposalsResult;

afterEach(() => {
  vi.useRealTimers();
});

describe("readProposals", () => {
  it("sends exactly { id, store: false } and clears its timer", async () => {
    vi.useFakeTimers();
    const sent: unknown[] = [];
    const r = await readProposals(
      {
        incidentProposals: async (p) => {
          sent.push(p);
          return RESULT;
        },
      },
      "inc_0123456789abcdef",
      30_000,
    );
    expect(r).toBe(RESULT);
    expect(sent).toEqual([{ id: "inc_0123456789abcdef", store: false }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("times out, and a rejection after that is swallowed", async () => {
    vi.useFakeTimers();
    let rejectLate: (e: Error) => void = () => {};
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const p = readProposals(
        {
          incidentProposals: () =>
            new Promise<IncidentProposalsResult>((_, reject) => {
              rejectLate = reject;
            }),
        },
        "inc_0123456789abcdef",
        30_000,
      );
      const settled = p.then(
        () => "resolved",
        () => "rejected",
      );
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await settled).toBe("rejected");
      rejectLate(new Error("late"));
      vi.useRealTimers();
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});
