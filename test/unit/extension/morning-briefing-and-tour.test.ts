// The morning briefing, the tour and Show Person.

import { describe, expect, test, vi } from "vitest";
import { standupWindowItems } from "../../../src/briefs/self-window.js";
import { activateWithDeps } from "../../../src/extension.js";
import {
  type Captured,
  cmd,
  flush,
  makeFixture,
  teardown,
  waitForConnect,
} from "./activation-fixture.js";
import { type ActivateDeps, type ClientLike, makeFakeClient } from "./fake-gateway-client.js";
import { BRIEF_BASE } from "./wiring-probes.js";

describe("the morning briefing, the tour and Show Person", () => {
  const STANDUP = (displayName: string | null) => ({
    kind: "standup",
    gaps: [],
    query: { sinceMs: Date.now() - 86_400_000, nowMs: Date.now() },
    identity: { personId: "p_me", displayName, source: "git", personRowExists: true },
  });
  type Answers = NonNullable<Parameters<typeof makeFixture>[0]["quickPickAnswers"]>;
  const answers = (...items: unknown[]): Answers => items as Answers;
  const pickLabels = (f: Captured & { deps: ActivateDeps }, call: number): string[] => {
    const qp = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
    return ((qp.mock.calls[call]?.[0] ?? []) as Array<{ label: string }>).map((i) => i.label);
  };

  test("the four commands are registered", async () => {
    const f = makeFixture({});
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      for (const id of [
        "nimbus.showBriefing",
        "nimbus.showEarlierBriefings",
        "nimbus.showTour",
        "nimbus.showPerson",
      ]) {
        expect(f.commandHandlers.has(id), id).toBe(true);
      }
    } finally {
      teardown(f);
    }
  });

  test("the briefing and the tour reach the Gateway's reads", async () => {
    const briefingLatest = vi.fn(async () => ({ run: null }));
    const briefingStatus = vi.fn(async () => {
      throw new Error("status down");
    });
    const briefingList = vi.fn(async () => ({ runs: [] }));
    const tourPlan = vi.fn(async () => {
      throw Object.assign(new Error("Method not found"), { code: -32601 });
    });
    const f = makeFixture({
      openClient: makeFakeClient({
        briefingLatest,
        briefingStatus,
        briefingList,
        tourPlan,
      } as unknown as Partial<ClientLike>),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.showBriefing")();
      expect(briefingLatest).toHaveBeenCalledTimes(1);
      expect(f.infoMessages).toContain("No briefing has run yet.");
      await cmd(f, "nimbus.showEarlierBriefings")();
      expect(briefingList).toHaveBeenCalledWith({ limit: 30 });
      await cmd(f, "nimbus.showTour")();
      expect(tourPlan).toHaveBeenCalledWith({});
      expect(f.warnMessages.some((m) => m.startsWith("This Gateway has no tour"))).toBe(true);
    } finally {
      teardown(f);
    }
  });

  test("after a standup, Show Person from the palette lists you", async () => {
    const agentsStandup = vi.fn(async () => STANDUP("Dana"));
    const f = makeFixture({
      openClient: makeFakeClient({ agentsStandup } as unknown as Partial<ClientLike>),
      quickPickAnswers: answers(standupWindowItems()[0], undefined),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.standup")();
      expect(agentsStandup).toHaveBeenCalledTimes(1);
      await cmd(f, "nimbus.showPerson")();
      expect(pickLabels(f, 1)).toEqual(["$(search) Search everyone in the index…", "You", "Dana"]);
    } finally {
      teardown(f);
    }
  });

  test("after Who owns this?, Show Person from the palette lists the owner", async () => {
    const agentsOwnership = vi.fn(async () => ({
      ...BRIEF_BASE,
      kind: "ownership",
      query: { path: "src/a.ts", service: null, itemUrl: null },
      target: {
        kind: "source_file",
        displayPath: "src/a.ts",
        owners: [
          { externalId: "p_ada", label: "Ada", share: 0.7, resolved: true },
          { externalId: "git:b@x.io", label: "b@x.io", share: 0.3, resolved: false },
        ],
        ownerCount: 2,
        ownersAboveFloor: 2,
        truncated: false,
      },
      parentDirectory: null,
      service: null,
      coverage: {
        lastPassAt: null,
        lastDurationMs: 0,
        rootsTotal: 1,
        rootsCovered: 1,
        rootsWithRemote: 1,
        filesCovered: 1,
        filesExcluded: 0,
        servicesBound: 0,
        ownersEmitted: 2,
        entitiesReaped: 0,
      },
    }));
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      activeEditor: { text: "x", fileName: "/home/dev/proj/src/a.ts" },
      openClient: makeFakeClient({ agentsOwnership } as unknown as Partial<ClientLike>),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.ownership")();
      expect(agentsOwnership).toHaveBeenCalledTimes(1);
      await cmd(f, "nimbus.showPerson")();
      expect(pickLabels(f, 0)).toEqual([
        "$(search) Search everyone in the index…",
        "Owners from your last Who owns this?",
        "Ada",
      ]);
    } finally {
      teardown(f);
    }
  });

  test("an e-mail-shaped name for you is shown as you", async () => {
    const agentsStandup = vi.fn(async () => STANDUP("dana@example.com"));
    const f = makeFixture({
      openClient: makeFakeClient({ agentsStandup } as unknown as Partial<ClientLike>),
      quickPickAnswers: answers(standupWindowItems()[0], undefined),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.standup")();
      await cmd(f, "nimbus.showPerson")();
      expect(pickLabels(f, 1)).toEqual(["$(search) Search everyone in the index…", "You", "you"]);
    } finally {
      teardown(f);
    }
  });

  test("a reconnect forgets who you are", async () => {
    const agentsStandup = vi.fn(async () => STANDUP("Dana"));
    const f = makeFixture({
      openClient: makeFakeClient({ agentsStandup } as unknown as Partial<ClientLike>),
      quickPickAnswers: answers(standupWindowItems()[0]),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.standup")();
      await cmd(f, "nimbus.reconnect")();
      await flush();
      await cmd(f, "nimbus.showPerson")();
      expect(f.deps.window.showInputBox).toHaveBeenCalledTimes(1);
    } finally {
      teardown(f);
    }
  });
});
