// The briefs about you and your team.

import { describe, expect, test, vi } from "vitest";
import { ALL_SERVICES_LABEL } from "../../../src/briefs/excellence-input.js";
import { negotiateWindowItems, standupWindowItems } from "../../../src/briefs/self-window.js";
import { STANDUP_UNSUPPORTED } from "../../../src/briefs/team-day-commands.js";
import { activateWithDeps } from "../../../src/extension.js";
import {
  type Captured,
  cmd,
  flush,
  makeFixture,
  teardown,
  waitForConnect,
} from "./activation-fixture.js";
import {
  type ActivateDeps,
  type ClientLike,
  connectsOnce,
  makeFakeClient,
} from "./fake-gateway-client.js";

describe("the team-day briefs", () => {
  const SERVICE = {
    id: "pay",
    declared: true,
    sources: [],
    repos: [],
    owners: [],
    notes: [],
  };
  const methodNotFound = () => Object.assign(new Error("Method not found"), { code: -32601 });
  const teamDayClient = (extra: Record<string, unknown>) =>
    makeFakeClient(extra as unknown as Partial<ClientLike>);
  const pickLabels = (f: Captured & { deps: ActivateDeps }, call = 0): string[] => {
    const qp = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
    return ((qp.mock.calls[call]?.[0] ?? []) as Array<{ label: string }>).map((i) => i.label);
  };
  // The fixture's answer list is typed for other pickers; a window item is
  // what the team-day pick resolves to.
  type Answers = NonNullable<Parameters<typeof makeFixture>[0]["quickPickAnswers"]>;
  const answers = (...items: unknown[]): Answers => items as Answers;

  test("the three commands are registered", async () => {
    const f = makeFixture({});
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      for (const id of [
        "nimbus.brief.standup",
        "nimbus.brief.negotiate",
        "nimbus.brief.excellence",
      ]) {
        expect(f.commandHandlers.has(id), id).toBe(true);
      }
    } finally {
      teardown(f);
    }
  });

  test("the contribution record ignores a forwarded argument and sends {} through the gate", async () => {
    const agentsNegotiate = vi.fn(async () => {
      throw new Error("boom");
    });
    const f = makeFixture({
      openClient: teamDayClient({ agentsNegotiate }),
      quickPickAnswers: answers(negotiateWindowItems()[0]),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.negotiate")({ personId: "x" });
      expect(agentsNegotiate).toHaveBeenCalledTimes(1);
      expect(agentsNegotiate).toHaveBeenCalledWith({}, { timeoutMs: 120_000 });
      // Through the gate: its preview, naming the call, was shown before the send.
      const warn = f.deps.window.showWarningMessage as unknown as ReturnType<typeof vi.fn>;
      const preview = warn.mock.calls.findIndex(
        (c) =>
          c[0] === "Send this to the Nimbus agent?" &&
          JSON.stringify(c[1]).includes("agents.negotiate"),
      );
      expect(preview).toBeGreaterThanOrEqual(0);
      const shownAt = warn.mock.invocationCallOrder[preview] ?? Number.POSITIVE_INFINITY;
      const sentAt = agentsNegotiate.mock.invocationCallOrder[0] ?? Number.NEGATIVE_INFINITY;
      expect(shownAt).toBeLessThan(sentAt);
    } finally {
      teardown(f);
    }
  });

  test("service health's scope pick lists the catalog's declared services", async () => {
    const servicesList = vi.fn(async () => ({ services: [SERVICE], matched: 1 }));
    const f = makeFixture({
      openClient: teamDayClient({ servicesList }),
      quickPickAnswers: [undefined],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.excellence")();
      const labels = pickLabels(f);
      expect(labels[0]).toBe(ALL_SERVICES_LABEL);
      expect(labels).toContain("pay");
    } finally {
      teardown(f);
    }
  });

  test("a Gateway with no service catalog says so, with only All declared services after", async () => {
    const servicesList = vi.fn(async () => {
      throw methodNotFound();
    });
    const f = makeFixture({
      openClient: teamDayClient({ servicesList }),
      quickPickAnswers: [undefined],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.excellence")();
      expect(pickLabels(f)).toEqual([
        "Services could not be listed — this Gateway has no service catalog",
        ALL_SERVICES_LABEL,
      ]);
    } finally {
      teardown(f);
    }
  });

  test("the per-service briefs' pick still lists the catalog, then All services", async () => {
    const servicesList = vi.fn(async () => ({ services: [SERVICE], matched: 1 }));
    const f = makeFixture({
      openClient: teamDayClient({ servicesList }),
      quickPickAnswers: [undefined],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.decisions")();
      expect(pickLabels(f)).toEqual(["pay", "All services"]);
    } finally {
      teardown(f);
    }
  });

  test("the per-service briefs' pick offers only All services without a catalog", async () => {
    const servicesList = vi.fn(async () => {
      throw methodNotFound();
    });
    const f = makeFixture({
      openClient: teamDayClient({ servicesList }),
      quickPickAnswers: [undefined],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.decisions")();
      expect(pickLabels(f)).toEqual(["All services"]);
    } finally {
      teardown(f);
    }
  });

  test("disconnected, each of the three says so and asks nothing", async () => {
    const agentsStandup = vi.fn();
    const agentsNegotiate = vi.fn();
    const agentsExcellence = vi.fn();
    const f = makeFixture({
      openClient: connectsOnce(teamDayClient({ agentsStandup, agentsNegotiate, agentsExcellence })),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.reconnect")();
      await flush();
      for (const id of [
        "nimbus.brief.standup",
        "nimbus.brief.negotiate",
        "nimbus.brief.excellence",
      ]) {
        f.infoMessages.length = 0;
        await cmd(f, id)();
        expect(f.infoMessages, id).toContain("Nimbus: not connected to the Gateway.");
      }
      const qp = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
      expect(qp).not.toHaveBeenCalled();
      expect(agentsStandup).not.toHaveBeenCalled();
      expect(agentsNegotiate).not.toHaveBeenCalled();
      expect(agentsExcellence).not.toHaveBeenCalled();
    } finally {
      teardown(f);
    }
  });

  test("a -32601 latched on one connection is gone after a reconnect", async () => {
    const agentsStandup = vi.fn(async () => {
      throw methodNotFound();
    });
    const window = standupWindowItems()[0];
    const f = makeFixture({
      openClient: teamDayClient({ agentsStandup }),
      quickPickAnswers: answers(window, window),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.standup")();
      expect(agentsStandup).toHaveBeenCalledTimes(1);
      // Latched: the second run asks nothing.
      await cmd(f, "nimbus.brief.standup")();
      expect(agentsStandup).toHaveBeenCalledTimes(1);
      expect(f.warnMessages).toContain(STANDUP_UNSUPPORTED);
      await cmd(f, "nimbus.reconnect")();
      await flush();
      await cmd(f, "nimbus.brief.standup")();
      expect(agentsStandup).toHaveBeenCalledTimes(2);
    } finally {
      teardown(f);
    }
  });
});
