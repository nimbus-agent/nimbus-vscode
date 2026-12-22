// The Incidents view and the On-call brief.

import { describe, expect, test, vi } from "vitest";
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

describe("the Incidents view and the On-call brief", () => {
  const NOW_MS = Date.now();
  const PD_SUMMARY = {
    id: "inc_0123456789abcdef",
    triggerItemId: "pagerduty:Q1",
    triggerService: "pagerduty",
    service: "pay",
    title: "Checkout is down",
    severity: "high",
    status: "open",
    openedAtMs: NOW_MS - 3_600_000,
    version: 1,
    assembledAtMs: NOW_MS - 120_000,
    checkedAtMs: NOW_MS - 60_000,
  };
  const listResult = (records: unknown[]) => ({
    status: records.length > 0 ? "ok" : "none",
    records,
    sources: [],
  });
  const ONCALL_BRIEF = {
    agentVersion: 1,
    generatedAt: NOW_MS,
    latencyMs: 5,
    gaps: [],
    kind: "oncall",
    query: { sinceMs: NOW_MS - 24 * 3600_000, nowMs: NOW_MS },
    selection: "explicit",
    incident: null,
    otherActiveIncidents: [],
    syncFreshness: { lastSyncMs: NOW_MS - 60_000, ageMs: 60_000, reason: null },
    onCallNow: null,
    binding: { nimbusServiceId: null, pagerdutyServiceId: null },
    deployment: null,
    change: null,
    ciRun: null,
    messages: [],
    priorIncidents: [],
    counts: { messages: 0, priorIncidents: 0 },
    truncatedCount: 0,
  };
  const incidentClient = (extra: Record<string, unknown>) =>
    makeFakeClient(extra as unknown as Partial<ClientLike>);
  const incidentRows = async (f: Captured): Promise<Array<{ id?: string }>> => {
    const provider = f.treeProviders.get("nimbus.incidentsView");
    if (provider === undefined) throw new Error("the Incidents view was not created");
    return (await provider.getChildren()) as Array<{ id?: string }>;
  };
  const pickItems = (f: Captured & { deps: ActivateDeps }, call = 0): Array<{ label: string }> => {
    const qp = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
    return (qp.mock.calls[call]?.[0] ?? []) as Array<{ label: string }>;
  };

  test("on connect the view loads the open and the recent records", async () => {
    const incidentList = vi.fn(async () => listResult([PD_SUMMARY]));
    const f = makeFixture({ openClient: incidentClient({ incidentList }) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const rows = await incidentRows(f);
      expect(incidentList.mock.calls).toEqual([[{ open: true, limit: 200 }], [{ limit: 50 }]]);
      expect(rows.map((r) => r.id)).toContain("incident:inc_0123456789abcdef");
    } finally {
      teardown(f);
    }
  });

  test("visible starts the 5-minute refresh, hidden stops it", async () => {
    const f = makeFixture({ openClient: incidentClient({}) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const provider = f.treeProviders.get("nimbus.incidentsView") as unknown as {
        onDidChangeTreeData: (l: () => void) => { dispose(): void };
      };
      let fired = 0;
      provider.onDidChangeTreeData(() => {
        fired += 1;
      });
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      vi.advanceTimersByTime(300_000);
      expect(fired).toBe(0); // created hidden: nothing polls
      f.fireTreeVisibility("nimbus.incidentsView", true);
      vi.advanceTimersByTime(299_999);
      expect(fired).toBe(0);
      vi.advanceTimersByTime(1);
      expect(fired).toBe(1);
      f.fireTreeVisibility("nimbus.incidentsView", false);
      vi.advanceTimersByTime(900_000);
      expect(fired).toBe(1);
    } finally {
      vi.useRealTimers();
      teardown(f);
    }
  });

  test("a view created visible polls from the start, and disposal stops it", async () => {
    const f = makeFixture({ openClient: incidentClient({}), treeViewsVisible: true });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      activateWithDeps(f.ctx, f.deps);
      const provider = f.treeProviders.get("nimbus.incidentsView") as unknown as {
        onDidChangeTreeData: (l: () => void) => { dispose(): void };
      };
      let fired = 0;
      provider.onDidChangeTreeData(() => {
        fired += 1;
      });
      vi.advanceTimersByTime(300_000);
      expect(fired).toBe(1);
      teardown(f);
      vi.advanceTimersByTime(900_000);
      expect(fired).toBe(1);
    } finally {
      vi.useRealTimers();
      teardown(f);
    }
  });

  test("a reconnect clears the incident latches", async () => {
    let call = 0;
    const incidentList = vi.fn(async () => {
      call += 1;
      if (call <= 2) throw Object.assign(new Error("Method not found"), { code: -32601 });
      return listResult([PD_SUMMARY]);
    });
    const f = makeFixture({ openClient: incidentClient({ incidentList }) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await incidentRows(f);
      expect(incidentList).toHaveBeenCalledTimes(2);
      // Latched: a second load asks nothing.
      await cmd(f, "nimbus.refreshIncidents")();
      await incidentRows(f);
      expect(incidentList).toHaveBeenCalledTimes(2);
      await cmd(f, "nimbus.reconnect")();
      await flush();
      const rows = await incidentRows(f);
      expect(incidentList).toHaveBeenCalledTimes(4);
      expect(rows.map((r) => r.id)).toContain("incident:inc_0123456789abcdef");
    } finally {
      teardown(f);
    }
  });

  test("the five commands are registered", async () => {
    const f = makeFixture({});
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      for (const id of [
        "nimbus.showIncidentRecord",
        "nimbus.showIncidentTimeline",
        "nimbus.showIncidentFindings",
        "nimbus.refreshIncidents",
        "nimbus.brief.oncall",
      ]) {
        expect(f.commandHandlers.has(id), id).toBe(true);
      }
    } finally {
      teardown(f);
    }
  });

  // A fresh client wrapper per call would read as a reconnect and refuse.
  test("Show Incident Record from a row reads that record on the same connection", async () => {
    const incidentGet = vi.fn(async () => ({ record: null, reason: "no_item" }));
    const f = makeFixture({
      openClient: incidentClient({
        incidentList: async () => listResult([PD_SUMMARY]),
        incidentGet,
      }),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const rows = await incidentRows(f);
      const row = rows.find((r) => r.id === "incident:inc_0123456789abcdef");
      await cmd(f, "nimbus.showIncidentRecord")(row);
      expect(incidentGet).toHaveBeenCalledWith("inc_0123456789abcdef");
      expect(f.infoMessages).toContain(
        "No incident record is stored for this id any more. Refresh the Incidents view.",
      );
      expect(f.warnMessages.join("\n")).not.toContain("connection changed");
    } finally {
      teardown(f);
    }
  });

  test("the On-call brief from a PagerDuty row sends { incidentId } through the gate", async () => {
    const agentsOncall = vi.fn(async () => ONCALL_BRIEF);
    const f = makeFixture({
      openClient: incidentClient({
        incidentList: async () => listResult([PD_SUMMARY]),
        agentsOncall,
      }),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const rows = await incidentRows(f);
      const row = rows.find((r) => r.id === "incident:inc_0123456789abcdef");
      await cmd(f, "nimbus.brief.oncall")(row);
      expect(agentsOncall).toHaveBeenCalledWith(
        { incidentId: "pagerduty:Q1" },
        { timeoutMs: 120_000 },
      );
      // Through the gate: its preview was shown before the send.
      const warn = f.deps.window.showWarningMessage as unknown as ReturnType<typeof vi.fn>;
      expect(warn).toHaveBeenCalled();
      expect(f.openedDocs.length).toBeGreaterThan(0);
    } finally {
      teardown(f);
    }
  });

  test("run bare, the brief's pick lists the open PagerDuty records", async () => {
    const incidentList = vi.fn(async () => listResult([PD_SUMMARY]));
    const agentsOncall = vi.fn(async () => ONCALL_BRIEF);
    const f = makeFixture({
      openClient: incidentClient({ incidentList, agentsOncall }),
      quickPickAnswers: [undefined],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.oncall")();
      expect(incidentList.mock.calls).toEqual([[{ open: true, source: "pagerduty", limit: 50 }]]);
      const labels = pickItems(f).map((i) => i.label);
      expect(labels).toContain("Checkout is down");
      expect(agentsOncall).not.toHaveBeenCalled();
    } finally {
      teardown(f);
    }
  });

  test("a failed list still offers assigned to me and a service", async () => {
    const incidentList = vi.fn(async () => {
      throw new Error("boom");
    });
    const f = makeFixture({
      openClient: incidentClient({ incidentList }),
      quickPickAnswers: [undefined],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.oncall")();
      const labels = pickItems(f).map((i) => i.label);
      expect(labels).toEqual([
        "$(account) Incidents assigned to me",
        "Open incidents could not be listed — boom",
        "$(server) A service…",
      ]);
    } finally {
      teardown(f);
    }
  });

  test("a refusal's Choose an Incident… button reopens the pick", async () => {
    const agentsOncall = vi.fn(async () => {
      throw Object.assign(new Error("ERR_ONCALL_INCIDENT_NOT_FOUND: use --incident"), {
        code: -32000,
      });
    });
    const f = makeFixture({
      openClient: incidentClient({
        incidentList: async () => listResult([PD_SUMMARY]),
        agentsOncall,
      }),
      infoMessageClicks: ["Choose an Incident…"],
      quickPickAnswers: [undefined],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const rows = await incidentRows(f);
      const row = rows.find((r) => r.id === "incident:inc_0123456789abcdef");
      await cmd(f, "nimbus.brief.oncall")(row);
      expect(f.infoMessages).toContain("That incident is no longer in the Nimbus index.");
      const qp = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
      expect(qp).toHaveBeenCalledTimes(1);
    } finally {
      teardown(f);
    }
  });

  test("disconnected, the brief says so and lists nothing", async () => {
    const incidentList = vi.fn(async () => listResult([]));
    const f = makeFixture({ openClient: connectsOnce(incidentClient({ incidentList })) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.reconnect")();
      await flush();
      await cmd(f, "nimbus.brief.oncall")();
      expect(f.infoMessages).toContain("Nimbus: not connected to the Gateway.");
      expect(incidentList).not.toHaveBeenCalled();
    } finally {
      teardown(f);
    }
  });
});
