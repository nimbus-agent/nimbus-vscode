// Local signals in the first render, the debug line, and a signal that applies only sometimes.

import { describe, expect, test, vi } from "vitest";
import type { ConnectionState } from "../../src/connection/connection-manager.js";
import { createController } from "../../src/context/controller.js";
import type { SignalSection, SignalSpec } from "../../src/context/signals.js";
import { buildSnapshot, type ContextSnapshot } from "../../src/context/snapshot.js";
import { editor, harness, section, silentLog, snap } from "./helpers/context-controller-harness.js";

describe("createController", () => {
  // Local signals cost nothing but a pass over data already in hand, so they
  // belong in the first render with their real rows. Marking them "Loading…"
  // repainted the signals mount twice per collection and made a screen reader
  // announce a loading row on every cursor rest.
  test("puts a local signal's real rows in the first render, never Loading…", async () => {
    const posted: Array<{ type: string; sections?: SignalSection[] }> = [];
    const localSpec: SignalSpec = {
      id: "problems",
      needsGateway: false,
      collect: async () => ({
        id: "problems",
        title: "Problems",
        rows: [{ label: "Line 3: boom" }],
      }),
      cacheKey: () => undefined,
    };
    const gatewaySpec: SignalSpec = {
      id: "blame",
      needsGateway: true,
      collect: async () => section(1),
      cacheKey: (s) => (s.line === undefined ? undefined : `${s.path}:${s.line}`),
    };
    const controller = createController({
      signals: [localSpec, gatewaySpec],
      signalDeps: {
        client: () => undefined,
        now: () => 0,
        searchLimit: () => 20,
        connectorHealth: () => ({ count: 0, names: [] }),
      },
      connection: {
        current: () => ({ kind: "connected" }) as ConnectionState,
        onState: () => ({ dispose: () => undefined }),
      },
      post: (m) => posted.push(m as { type: string; sections?: SignalSection[] }),
      isVisible: () => true,
      log: silentLog as never,
    });
    await controller.collect(snap(1));
    const first = posted[0];
    expect(first?.type).toBe("render");
    const problems = first?.sections?.find((s) => s.id === "problems");
    expect(problems?.rows.map((r) => r.label)).toEqual(["Line 3: boom"]);
    expect(problems?.loading).toBeUndefined();
    // The Gateway-backed one is still the only late arrival.
    expect(first?.sections?.find((s) => s.id === "blame")?.loading).toBe(true);
    // Order is signal order, whichever resolves first.
    expect(first?.sections?.map((s) => s.id)).toEqual(["problems", "blame"]);
  });

  // Both shapes a failure can take. The shipped local collectors answer
  // synchronously, so for them it is a throw rather than a rejection — and it
  // must land in the same error row, never escape collect() and cost the render.
  test.each([
    {
      shape: "rejects",
      collect: async (): Promise<SignalSection> => {
        throw new Error("local exploded");
      },
    },
    {
      shape: "throws synchronously",
      collect: (): SignalSection => {
        throw new Error("local exploded");
      },
    },
  ])("a local signal that $shape renders an error row in the first render", async ({ collect }) => {
    const posted: Array<{ type: string; sections?: SignalSection[] }> = [];
    const controller = createController({
      signals: [{ id: "problems", needsGateway: false, collect, cacheKey: () => undefined }],
      signalDeps: {
        client: () => undefined,
        now: () => 0,
        searchLimit: () => 20,
        connectorHealth: () => ({ count: 0, names: [] }),
      },
      connection: {
        current: () => ({ kind: "connected" }) as ConnectionState,
        onState: () => ({ dispose: () => undefined }),
      },
      post: (m) => posted.push(m as { type: string; sections?: SignalSection[] }),
      isVisible: () => true,
      log: silentLog as never,
    });
    await controller.collect(snap(1));
    expect(posted[0]?.sections?.[0]?.rows[0]?.label).toContain("local exploded");
    expect(posted[0]?.sections?.[0]?.loading).toBeUndefined();
  });

  // The panel's cadence — debounce tiers, cache hits, git churn — was
  // otherwise unobservable from the output channel; see the two tests below.
  test("logs one debug line per collection, naming the signals it ran", async () => {
    const h = harness({ collect: async () => section(1) });
    await h.controller.collect(snap(1, 3));
    const debugs = h.log.lines.filter((l) => l.startsWith("[debug]"));
    expect(debugs).toHaveLength(1);
    expect(debugs[0]).toContain("src/a.ts:3");
  });

  test("says which signals were served from cache on a repeat collection", async () => {
    const h = harness({ collect: async () => section(1) });
    await h.controller.collect(snap(1, 3));
    h.log.lines.length = 0;
    await h.controller.collect(snap(2, 3));
    expect(h.log.lines.join("\n")).toContain("cached");
  });
});

describe("an applies-gated signal (Infrastructure drift)", () => {
  const tfEditor = { ...editor, path: "infra/main.tf", languageId: "terraform" };

  function iacHarness(connected: boolean) {
    const posted: Array<{ type: string; sections?: SignalSection[]; section?: SignalSection }> = [];
    const listeners: Array<(s: ConnectionState) => void> = [];
    let state = (connected ? { kind: "connected" } : { kind: "disconnected" }) as ConnectionState;
    const collect = vi.fn(
      async (s: ContextSnapshot): Promise<SignalSection> => ({
        id: "iac",
        title: "Infrastructure drift",
        rows: [{ label: s.fileDir ?? "" }],
      }),
    );
    const spec: SignalSpec = {
      id: "iac",
      needsGateway: true,
      suppressWhenEmpty: true,
      collect,
      applies: (s) => s.languageId === "terraform",
      cacheKey: () => undefined,
    };
    const controller = createController({
      signals: [spec],
      signalDeps: {
        client: () => undefined,
        now: () => 0,
        searchLimit: () => 20,
        connectorHealth: () => ({ count: 0, names: [] }),
      },
      connection: {
        current: () => state,
        onState: (l) => {
          listeners.push(l);
          return { dispose: () => undefined };
        },
      },
      post: (m) => posted.push(m as (typeof posted)[number]),
      isVisible: () => true,
      log: silentLog,
    });
    const fire = (s: ConnectionState): void => {
      state = s;
      for (const l of listeners) l(s);
    };
    return { controller, posted, collect, fire };
  }

  test.each([true, false])("a .ts file gets no slot at all (connected: %s)", async (connected) => {
    const h = iacHarness(connected);
    await h.controller.collect(snap(1));
    const titles = h.posted.flatMap((m) => [
      ...(m.sections ?? []),
      ...(m.section ? [m.section] : []),
    ]);
    expect(titles.filter((t) => t.id === "iac")).toEqual([]);
    expect(h.collect).not.toHaveBeenCalled();
  });

  test("a .tf file while disconnected gets a suppressed placeholder, no fetch", async () => {
    const h = iacHarness(false);
    await h.controller.collect(buildSnapshot({ generation: 1, editor: tfEditor }));
    const render = h.posted[0] as { sections: SignalSection[] };
    expect(render.sections).toHaveLength(1);
    expect(render.sections[0]?.suppressWhenEmpty).toBe(true);
    expect(render.sections[0]?.empty).toBe("Needs the Nimbus Gateway.");
    expect(h.collect).not.toHaveBeenCalled();
  });

  test("a .tf file while connected is collected", async () => {
    const h = iacHarness(true);
    await h.controller.collect(buildSnapshot({ generation: 1, editor: tfEditor }));
    expect(h.collect).toHaveBeenCalledTimes(1);
  });

  test("refresh replays the last snapshot with its fileDir", async () => {
    const h = iacHarness(false);
    await h.controller.collect(
      buildSnapshot({ generation: 1, editor: { ...tfEditor, fileDir: "/w/infra" } }),
    );
    h.fire({ kind: "connected" } as ConnectionState);
    await vi.waitFor(() => expect(h.collect).toHaveBeenCalled());
    expect(h.collect.mock.calls[0]?.[0].fileDir).toBe("/w/infra");
  });
});
