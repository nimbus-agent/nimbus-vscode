// What the ownership brief hands on about the owners it found.

import { describe, expect, test } from "vitest";
import { createBriefCommands } from "../../src/briefs/commands.js";
import { EgressCancelled } from "../../src/egress/gated-client.js";
import type { Logger } from "../../src/logging.js";
import { FIRST_CONNECTION, harness, SECOND_CONNECTION } from "./helpers/briefs-commands-harness.js";

describe("brief commands", () => {
  describe("ownership hands its owners on", () => {
    function recordingLog(): { log: Logger; debugs: string[]; errors: string[] } {
      const debugs: string[] = [];
      const errors: string[] = [];
      const log = {
        error: (m: string) => errors.push(m),
        warn: () => undefined,
        info: () => undefined,
        debug: (m: string) => debugs.push(m),
      } as unknown as Logger;
      return { log, debugs, errors };
    }

    test("a successful brief calls onOwnership once, with the brief, after the tab opens", async () => {
      const seen: unknown[] = [];
      const order: string[] = [];
      const h = harness({
        onOwnership: (b) => {
          order.push("hand-on");
          seen.push(b);
        },
        openReadonly: async () => {
          order.push("open");
        },
      });
      await createBriefCommands(h.deps).ownership();
      expect(order).toEqual(["open", "hand-on"]);
      expect(seen).toHaveLength(1);
      expect((seen[0] as { kind: string }).kind).toBe("ownership");
    });

    test("cancelled at the gate does not call onOwnership", async () => {
      const seen: unknown[] = [];
      const h = harness({ onOwnership: (b) => seen.push(b) }, new EgressCancelled());
      await createBriefCommands(h.deps).ownership();
      expect(seen).toEqual([]);
    });

    test("a Gateway error does not call onOwnership", async () => {
      const seen: unknown[] = [];
      const h = harness({ onOwnership: (b) => seen.push(b) }, new Error("boom"));
      await createBriefCommands(h.deps).ownership();
      expect(h.errors).toHaveLength(1);
      expect(seen).toEqual([]);
    });

    test("a rejecting open does not call onOwnership", async () => {
      const seen: unknown[] = [];
      const h = harness({
        onOwnership: (b) => seen.push(b),
        openReadonly: async () => {
          throw new Error("no tab");
        },
      });
      await createBriefCommands(h.deps).ownership();
      expect(seen).toEqual([]);
    });

    test("a throwing onOwnership is logged at debug without its text and raises no notification", async () => {
      const rec = recordingLog();
      const h = harness({
        log: rec.log,
        onOwnership: () => {
          throw new Error("secret-detail");
        },
      });
      await createBriefCommands(h.deps).ownership();
      expect(h.opened).toHaveLength(1);
      expect(h.errors).toEqual([]);
      expect(h.actions).toEqual([]);
      expect(rec.errors).toEqual([]);
      expect(rec.debugs.length).toBeGreaterThan(0);
      expect(rec.debugs.join("\n")).not.toContain("secret-detail");
    });

    test("a reconnect while the tab opens skips the hand-off, so old owners are not written back", async () => {
      const seen: unknown[] = [];
      const rec = recordingLog();
      let live: unknown = FIRST_CONNECTION;
      const h = harness({
        log: rec.log,
        connection: () => live,
        onOwnership: (b) => seen.push(b),
        openReadonly: async () => {
          live = SECOND_CONNECTION;
        },
      });
      await createBriefCommands(h.deps).ownership();
      expect(seen).toEqual([]);
      expect(h.errors).toEqual([]);
      expect(h.infos).toEqual([]);
      expect(rec.debugs.some((m) => m.includes("connection changed"))).toBe(true);
    });

    test("a disconnect while the tab opens skips the hand-off too", async () => {
      const seen: unknown[] = [];
      let live: unknown = FIRST_CONNECTION;
      const h = harness({
        connection: () => live,
        onOwnership: (b) => seen.push(b),
        openReadonly: async () => {
          live = undefined;
        },
      });
      await createBriefCommands(h.deps).ownership();
      expect(seen).toEqual([]);
    });

    test("a Retry sent on a new connection hands off when that connection is still live", async () => {
      const seen: unknown[] = [];
      let live: unknown = FIRST_CONNECTION;
      const h = harness(
        { connection: () => live, onOwnership: (b) => seen.push(b) },
        new Error("boom"),
      );
      h.retryOnce = true;
      h.onFirstFailure = () => {
        live = SECOND_CONNECTION;
      };
      await createBriefCommands(h.deps).ownership();
      expect(h.calls).toHaveLength(2);
      expect(seen).toHaveLength(1);
    });

    test("without onOwnership the brief behaves as before", async () => {
      const h = harness();
      await createBriefCommands(h.deps).ownership();
      expect(h.opened).toHaveLength(1);
    });
  });
});
