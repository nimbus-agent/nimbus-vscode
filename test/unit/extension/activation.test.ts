// What activation registers: commands, tree views, the quick menu, and what it does at start and at dispose.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { commands, ThemeIcon } from "vscode";
import { activate, activateWithDeps } from "../../../src/extension.js";
import type { ExtensionContextLike } from "../../../src/vscode-shim.js";
import { FakeMemento } from "../helpers/fake-memento.js";
import { commands as contributed } from "../helpers/manifest.js";
import { cmd, flush, makeFixture, teardown, waitForConnect } from "./activation-fixture.js";
import { type ClientLike, makeFakeClient } from "./fake-gateway-client.js";

describe("activateWithDeps", () => {
  test("registers the expected commands and pushes disposables to ctx.subscriptions", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();

    const expected = [
      "nimbus.ask",
      "nimbus.askAboutSelection",
      "nimbus.search",
      "nimbus.searchSelection",
      "nimbus.newConversation",
      "nimbus.startGateway",
      "nimbus.reconnect",
      "nimbus.openLogs",
      "nimbus.showPendingHitl",
      "nimbus.quickActions",
      "nimbus.refreshAudit",
      "nimbus.openAuditEntry",
      "nimbus.refreshSessions",
      "nimbus.openSession",
      "nimbus.refreshIndex",
      "nimbus.openIndexItem",
      "nimbus.askAboutIndexItem",
    ];
    for (const id of expected) {
      expect(f.commandHandlers.has(id), `command ${id} missing`).toBe(true);
    }
    expect(f.ctx.subscriptions.length).toBeGreaterThanOrEqual(16);
  });

  test("registers the four SCM commands", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    for (const id of [
      "nimbus.generateCommitMessage",
      "nimbus.reviewChanges",
      "nimbus.generateTests",
      "nimbus.generateDocstrings",
    ]) {
      expect(f.commandHandlers.has(id)).toBe(true);
    }
  });

  test("registers the six brief commands", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    for (const id of [
      "nimbus.brief.why",
      "nimbus.brief.ghost",
      "nimbus.brief.conflicts",
      "nimbus.brief.huddle",
      "nimbus.brief.janitor",
      "nimbus.brief.preflight",
    ]) {
      expect(f.commandHandlers.has(id), `command ${id} missing`).toBe(true);
    }
  });

  test("a non-file editor is not offered to the brief commands", async () => {
    // Same rule real-hover.ts already applies to the hover: an untitled
    // buffer has no path to blame, and a virtual document — our own
    // read-only brief tabs included — is not in any repo.
    const f = makeFixture({
      activeEditor: {
        text: "",
        fileName: "Nimbus — Why is this here?.md",
        languageId: "markdown",
        scheme: "nimbus-readonly",
      },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.brief.why")();
    expect(f.infoMessages).toContain('Nimbus: Open a file to run "Why is this here?".');
  });

  test("registers the eight sidebar tree views in the nimbus container", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const reg = f.deps.window.registerTreeDataProvider as unknown as ReturnType<typeof vi.fn>;
    const viewIds = reg.mock.calls.map((c) => c[0]);
    expect(viewIds).toEqual([
      "nimbus.auditView",
      "nimbus.egressView",
      "nimbus.agentsView",
      "nimbus.indexView",
      "nimbus.branchView",
      "nimbus.sessionsView",
      "nimbus.workflowsView",
    ]);
    // Created, not registered: Connectors so its rows can be revealed, Incidents
    // for the visibility events its 5-minute refresh needs.
    const created = f.deps.window.createTreeView as unknown as ReturnType<typeof vi.fn>;
    expect(created.mock.calls.map((c) => c[0])).toEqual([
      "nimbus.connectorsView",
      "nimbus.incidentsView",
    ]);
  });

  test("the Connectors view's provider can walk back to the root, which reveal needs", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.connectorsView") as unknown as {
      getParent?: unknown;
    };
    expect(typeof provider.getParent).toBe("function");
  });

  test("the Connectors view turns a row's icon id into a ThemeIcon", async () => {
    const slack = {
      serviceId: "slack",
      status: "error" as const,
      lastSyncAt: 1_700_000_000_000,
      nextSyncAt: null,
      intervalMs: 60000,
      itemCount: 42,
      lastError: "401",
      consecutiveFailures: 3,
      depth: "summary" as const,
      enabled: true,
    };
    const f = makeFixture({
      openClient: makeFakeClient({
        connectorListStatus: async () => [slack],
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.connectorsView");
    const [row] = (await provider?.getChildren()) ?? [];
    const icon = provider?.getTreeItem(row)?.iconPath as { id?: string } | undefined;
    expect(icon).toBeInstanceOf(ThemeIcon);
    expect(typeof icon?.id).toBe("string");
    teardown(f);
  });

  test("nimbus.quickActions runs the picked action's command", async () => {
    const f = makeFixture({});
    const qp = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
    qp.mockResolvedValueOnce({ label: "$(search) Search", command: "nimbus.search" });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickActions")();
    const exec = f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>;
    expect(exec.mock.calls.some((c) => c[0] === "nimbus.search")).toBe(true);
  });

  test("nimbus.quickActions is a no-op when the menu is dismissed", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const exec = f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>;
    const before = exec.mock.calls.length;
    await cmd(f, "nimbus.quickActions")();
    // showQuickPick resolves undefined by default → no command dispatched.
    expect(exec.mock.calls).toHaveLength(before);
  });

  test("nimbus.openLogs reveals the output channel", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const before = f.outputShownGetter;
    const handler = f.commandHandlers.get("nimbus.openLogs");
    if (handler === undefined) throw new Error("openLogs handler not registered");
    handler();
    expect(f.outputShownGetter).toBeGreaterThan(before);
  });

  test("disposing every subscription tears down without throwing", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(() => {
      for (const s of f.ctx.subscriptions) s.dispose();
    }).not.toThrow();
  });

  test("nimbus.openWalkthrough opens the Get Started walkthrough", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await flush();
    await f.commandHandlers.get("nimbus.openWalkthrough")?.();
    expect(f.deps.commands.executeCommand).toHaveBeenCalledWith(
      "workbench.action.openWalkthrough",
      "nimbus-agent.nimbus-vscode#nimbusGettingStarted",
    );
  });
});

describe("activate", () => {
  test("hands activateWithDeps the real window, workspace and commands, so every command the manifest offers registers", () => {
    const registered: string[] = [];
    const register = vi.spyOn(commands, "registerCommand").mockImplementation(((id: string) => {
      registered.push(id);
      return { dispose: () => undefined };
    }) as typeof commands.registerCommand);
    // Gateway discovery reads the user's data directory: point every place it
    // looks at an empty temp directory, so no real state file or socket is seen.
    const home = mkdtempSync(join(tmpdir(), "nimbus-activate-"));
    for (const k of [
      "APPDATA",
      "LOCALAPPDATA",
      "HOME",
      "USERPROFILE",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_RUNTIME_DIR",
    ]) {
      vi.stubEnv(k, home);
    }
    const ctx: ExtensionContextLike = {
      subscriptions: [],
      workspaceState: new FakeMemento(),
      globalState: new FakeMemento(),
    };
    try {
      activate(ctx as never);
      expect(contributed.length).toBeGreaterThan(100);
      const offeredOnly = contributed
        .map((c) => c.command)
        .filter((id) => !registered.includes(id));
      expect(offeredOnly, "in package.json, but nothing runs them").toEqual([]);
      expect(ctx.subscriptions.length).toBeGreaterThan(0);
    } finally {
      for (const s of ctx.subscriptions) s.dispose();
      register.mockRestore();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("views racing deactivation", () => {
  // teardown() closes the client but leaves the manager's last state —
  // "connected" — in place: the window a load can still land in.
  // Index says it failed rather than showing an empty index: an empty page would
  // read as "nothing more to load".
  test("the Sessions and Index views load nothing once the client is gone, rather than throwing", async () => {
    const sessionList = vi.fn(async () => ({ sessions: [] }));
    const queryItems = vi.fn(async () => ({ items: [] }));
    const f = makeFixture({
      openClient: makeFakeClient({ sessionList, queryItems } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const sessions = f.treeProviders.get("nimbus.sessionsView");
    const index = f.treeProviders.get("nimbus.indexView");
    teardown(f);
    const sessionRows = (await sessions?.getChildren()) as Array<{ label: string }>;
    const indexRows = (await index?.getChildren()) as Array<{ label: string; tooltip?: string }>;
    expect(sessionRows.map((r) => r.label)).toEqual(["No saved sessions yet"]);
    expect(indexRows.map((r) => r.label)).toEqual(["Failed to load index"]);
    expect(indexRows[0]?.tooltip).toBe("not connected");
    expect(sessionList).not.toHaveBeenCalled();
    expect(queryItems).not.toHaveBeenCalled();
  });
});
