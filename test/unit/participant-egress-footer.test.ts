// The egress delta footer of a chat turn.

import { describe, expect, test, vi } from "vitest";
import { runParticipantTurn } from "../../src/chat-participant/participant.js";
import { spyLogger } from "./helpers/fake-loggers.js";
import { deps, fakeClient, fakeSink, noCancel, req } from "./helpers/participant-turn-fakes.js";

describe("egress delta footer", () => {
  function headSeq(counts: number[]): () => Promise<{ head: string; count: number }> {
    let i = 0;
    return async () => {
      const count = counts[Math.min(i, counts.length - 1)] ?? 0;
      i += 1;
      return { head: "h", count };
    };
  }

  test("a free-form answer reports rows appended during the turn", async () => {
    const f = fakeSink();
    await runParticipantTurn(
      req({ prompt: "q" }),
      deps({ client: () => fakeClient({ egressHead: headSeq([5, 7]) }) }),
      f.sink,
      noCancel,
    );
    expect(f.md.join("")).toContain("2 rows appended");
  });

  test("a zero delta says nothing left the machine", async () => {
    const f = fakeSink();
    await runParticipantTurn(
      req({ prompt: "q" }),
      deps({ client: () => fakeClient({ egressHead: headSeq([5, 5]) }) }),
      f.sink,
      noCancel,
    );
    expect(f.md.join("")).toContain("nothing left this machine");
  });

  test("a failing egressHead suppresses the footer without breaking the answer", async () => {
    const f = fakeSink();
    await runParticipantTurn(
      req({ prompt: "q" }),
      deps({
        client: () =>
          fakeClient({
            egressHead: async () => {
              throw new Error("no ledger");
            },
          }),
      }),
      f.sink,
      noCancel,
    );
    expect(f.md.join(" ")).toContain("hi"); // the answer still rendered
    expect(f.md.join(" ")).not.toContain("Egress:");
  });

  test("a ledger that fails only AFTER the answer drops the footer rather than guessing", async () => {
    // The "before" read succeeded, so the turn had a baseline — but with no
    // "after" count there is no delta to state, and a guessed zero would be the
    // one false receipt this footer exists to prevent.
    const f = fakeSink();
    const log = spyLogger();
    let reads = 0;
    await runParticipantTurn(
      req({ prompt: "q" }),
      deps({
        log,
        client: () =>
          fakeClient({
            egressHead: async () => {
              reads += 1;
              if (reads === 1) return { head: "h", count: 5 };
              throw new Error("ledger locked");
            },
          }),
      }),
      f.sink,
      noCancel,
    );
    expect(reads).toBe(2);
    expect(f.md.join(" ")).toContain("hi");
    expect(f.md.join(" ")).not.toContain("Egress:");
    expect(log.warn).toHaveBeenCalledWith("participant: egressHead (after) failed: ledger locked");
  });

  test("ops commands get the footer too", async () => {
    const f = fakeSink();
    const catchup = vi.fn(async () => ({
      agentVersion: 1 as const,
      generatedAt: 1,
      latencyMs: 1,
      gaps: [],
      kind: "catchup" as const,
      query: { sinceMs: 86_400_000 },
      selfPersonId: null,
      involvement: {
        ownedServices: [],
        activeRepos: [],
        incidentServices: [],
        collaboratorPersonIds: [],
      },
      sections: [],
    }));
    await runParticipantTurn(
      req({ prompt: "", command: "incident" }),
      deps({ client: () => fakeClient({ briefs: { catchup }, egressHead: headSeq([1, 2]) }) }),
      f.sink,
      noCancel,
    );
    expect(f.md.join("")).toContain("1 row appended");
  });
});
