// The Audit, Sessions, Agents and egress views: what their providers list, and what their rows do.

import { describe, expect, test, vi } from "vitest";
import { activateWithDeps } from "../../../src/extension.js";
import { cmd, makeFixture, waitForConnect } from "./activation-fixture.js";
import { type ClientLike, makeFakeClient } from "./fake-gateway-client.js";

describe("activateWithDeps", () => {
  test("the registered audit provider loads client rows and resolves theme icons", async () => {
    const auditList = vi.fn(async () => [
      {
        id: 1,
        actionType: "drive.read",
        hitlStatus: "approved",
        actionJson: "{}",
        timestamp: 1000,
      },
    ]);
    const f = makeFixture({
      openClient: makeFakeClient({ auditList } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.auditView");
    if (provider === undefined) throw new Error("audit provider not registered");
    const rows = await provider.getChildren(undefined);
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(auditList).toHaveBeenCalled();
    const item = provider.getTreeItem(rows[0]);
    // applyThemeIcons swapped the row's iconId for a real ThemeIcon on iconPath.
    expect(item.iconPath).toBeDefined();
  });

  test("the real read-only JSON opener bounds retained docs without throwing", async () => {
    const f = makeFixture({ realAuditDetail: true });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const open = cmd(f, "nimbus.openAuditEntry");
    // Open more than the eviction cap (50) to drive the prune loop.
    for (let i = 0; i < 55; i++) {
      await open({
        id: i,
        actionType: "x",
        hitlStatus: "approved",
        actionJson: "{}",
        timestamp: i,
      });
    }
    expect(f.ctx.subscriptions.length).toBeGreaterThan(0);
  });

  test("nimbus.openAuditEntry opens a read-only JSON doc for a valid entry", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(
      f,
      "nimbus.openAuditEntry",
    )({
      id: 3,
      actionType: "drive.read",
      hitlStatus: "approved",
      actionJson: '{"k":1}',
      timestamp: 1000,
    });
    expect(f.openedDocs).toHaveLength(1);
    expect(f.openedDocs[0]?.title).toBe("audit-3.json");
    expect(JSON.parse(f.openedDocs[0]?.content ?? "{}").action).toEqual({ k: 1 });
  });

  test("nimbus.openAuditEntry is a no-op for an unparseable argument", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.openAuditEntry")({ nope: true });
    expect(f.openedDocs).toHaveLength(0);
  });

  test.each([
    ["nimbus.refreshAudit", "audit"],
    ["nimbus.refreshSessions", "sessions"],
    ["nimbus.refreshIndex", "index"],
  ])("%s refreshes the %s view without throwing", async (command) => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(() => cmd(f, command)()).not.toThrow();
  });

  test("the registered sessions provider lists sessions via sessionList", async () => {
    const sessionList = vi.fn(async () => ({
      sessions: [
        {
          sessionId: "s1",
          lastWriteAt: 1,
          chunkCount: 2,
          title: null,
          pinned: false,
          pinnedAt: null,
        },
      ],
    }));
    const f = makeFixture({
      openClient: makeFakeClient({ sessionList } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.sessionsView");
    if (provider === undefined) throw new Error("sessions provider not registered");
    const rows = await provider.getChildren(undefined);
    expect(sessionList).toHaveBeenCalled();
    expect(rows[0]).toMatchObject({ label: "Session s1" });
  });

  test("the sessions provider shows an error row when sessionList fails", async () => {
    const sessionList = vi.fn(async () => {
      throw new Error("Method not found: session.list");
    });
    const f = makeFixture({
      openClient: makeFakeClient({ sessionList } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.sessionsView");
    if (provider === undefined) throw new Error("sessions provider not registered");
    const rows = (await provider.getChildren(undefined)) as Array<{ label: string }>;
    expect(sessionList).toHaveBeenCalled();
    expect(rows[0]?.label).toMatch(/failed to load/i);
  });

  test("a sessionList transport failure is reported to the connection manager", async () => {
    const sessionList = vi.fn(async () => {
      throw new Error("socket closed");
    });
    const f = makeFixture({
      openClient: makeFakeClient({ sessionList } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.sessionsView");
    if (provider === undefined) throw new Error("sessions provider not registered");
    await provider.getChildren(undefined);
    expect(f.outputAppendLines.some((l) => l.includes("Gateway transport is gone"))).toBe(true);
  });

  test("nimbus.openSession resumes the chosen session in the chat panel", async () => {
    const getSessionTranscript = vi.fn(async (_p: { sessionId: string; limit?: number }) => ({
      sessionId: "s5",
      turns: [],
      hasMore: false,
    }));
    const f = makeFixture({
      openClient: makeFakeClient({ getSessionTranscript } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.openSession")("s5");
    expect(f.webviewMessageHandlers.length).toBeGreaterThan(0); // the panel was created
    const call = getSessionTranscript.mock.calls[0]?.[0] as { sessionId: string } | undefined;
    expect(call?.sessionId).toBe("s5");
  });

  test("nimbus.openSession is a no-op for a non-string argument", async () => {
    const getSessionTranscript = vi.fn(async () => ({ sessionId: "", turns: [], hasMore: false }));
    const f = makeFixture({
      openClient: makeFakeClient({ getSessionTranscript } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.openSession")(undefined);
    expect(getSessionTranscript).not.toHaveBeenCalled();
  });

  test("the registered agents provider renders configured agents from settings", async () => {
    const f = makeFixture({
      cfg: { agents: [{ id: "researcher", label: "Researcher", description: "Deep research" }] },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.agentsView");
    if (provider === undefined) throw new Error("agents provider not registered");
    // The view is two groups now: built-in briefs first, configured agents
    // second. getChildren returns the raw SidebarItem rows (carrying iconId);
    // applyThemeIcons maps iconId -> iconPath only inside getTreeItem (mirrors
    // the audit provider test).
    const groups = (await provider.getChildren(undefined)) as Array<{ label: string }>;
    expect(groups.map((g) => g.label)).toEqual(["Built-in briefs", "Configured agents"]);
    const rows = await provider.getChildren(groups[1]);
    expect(rows[0]).toMatchObject({ label: "Researcher", iconId: "hubot" });
    const item = provider.getTreeItem(rows[0]);
    expect(item.iconPath).toBeDefined();
  });

  test("the registered egress provider lists ledger rows via egressList", async () => {
    const egressList = vi.fn(async () => ({
      rows: [
        {
          id: 1,
          timestamp: 0,
          destination: "gmail",
          method: "send",
          resultStatus: "authorized",
          hitlStatus: "approved",
        },
      ],
    }));
    const f = makeFixture({
      openClient: makeFakeClient({ egressList } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.egressView");
    if (provider === undefined) throw new Error("egress provider not registered");
    const rows = await provider.getChildren(undefined);
    expect(egressList).toHaveBeenCalled();
    expect(rows.length).toBeGreaterThanOrEqual(1);
  });
});
