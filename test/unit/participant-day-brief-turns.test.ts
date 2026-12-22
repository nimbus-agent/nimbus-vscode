// The day briefs run as chat turns.

import { describe, expect, test, vi } from "vitest";
import { runParticipantTurn } from "../../src/chat-participant/participant.js";
import type { CancellationLike } from "../../src/chat-participant/participant-types.js";
import { deps, fakeClient, fakeSink, noCancel, req } from "./helpers/participant-turn-fakes.js";

describe("runParticipantTurn: the day briefs", () => {
  const dayDeps = {
    latch: { get: () => undefined, set: vi.fn(), delete: vi.fn(), clear: vi.fn() },
    now: () => 0,
    safeUrl: (u: string) => u,
  };

  test("a usage answer sends nothing and prints no egress footer", async () => {
    const f = fakeSink();
    const head = vi.fn(async () => ({ head: "h", count: 3 }));
    await runParticipantTurn(
      req({ prompt: "2d", command: "standup" }),
      deps({ ...dayDeps, client: () => fakeClient({ egressHead: head }) }),
      f.sink,
      noCancel,
    );
    expect(f.md.join("")).not.toContain("Egress:");
  });

  test("a turn cancelled while the brief waits prints no egress footer", async () => {
    const f = fakeSink();
    let fire: () => void = () => undefined;
    let cancelled = false;
    const cancel: CancellationLike = {
      get isCancelled() {
        return cancelled;
      },
      onCancelled: (cb) => {
        fire = () => {
          cancelled = true;
          cb();
        };
        return { dispose: () => undefined };
      },
    };
    const client = fakeClient({
      egressHead: async () => ({ head: "h", count: 3 }),
      briefs: { standup: () => new Promise(() => undefined) },
    });
    const turn = runParticipantTurn(
      req({ prompt: "", command: "standup" }),
      deps({ ...dayDeps, client: () => client }),
      f.sink,
      cancel,
    );
    await new Promise((r) => setTimeout(r, 0));
    fire();
    await turn;
    expect(f.md).toEqual([]);
  });

  test("a sent brief is followed by the egress footer", async () => {
    const f = fakeSink();
    let count = 3;
    const client = fakeClient({
      egressHead: async () => ({ head: "h", count: count++ }),
      briefs: {
        excellence: async () =>
          ({
            agentVersion: 1,
            generatedAt: 0,
            latencyMs: 0,
            gaps: [],
            kind: "excellence",
          }) as never,
      },
    });
    await runParticipantTurn(
      req({ prompt: "", command: "excellence" }),
      deps({ ...dayDeps, client: () => client }),
      f.sink,
      noCancel,
    );
    expect(f.md.at(-1)).toContain("Egress: 1 row");
  });

  test("the empty-prompt hint names the day briefs", async () => {
    const f = fakeSink();
    await runParticipantTurn(req({ prompt: "" }), deps(dayDeps), f.sink, noCancel);
    expect(f.md.join("")).toContain("`/oncall`");
    expect(f.md.join("")).toContain("`/standup`");
    expect(f.md.join("")).toContain("`/excellence`");
  });
});
