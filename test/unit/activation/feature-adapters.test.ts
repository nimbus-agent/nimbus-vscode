import { beforeEach, describe, expect, test, vi } from "vitest";

const createAttachEntry = vi.hoisted(() =>
  vi.fn(() => ({ setActiveEditor: vi.fn(), documentClosed: vi.fn() })),
);
const incident = vi.hoisted(() => ({}));
const runOncallBrief = vi.hoisted(() => vi.fn(async () => undefined));
const sessions = vi.hoisted(() => ({ rename: vi.fn() }));
const createSessionCommands = vi.hoisted(() => vi.fn(() => sessions));
const registerContextView = vi.hoisted(() => vi.fn(() => ({ dispose: () => {} })));
vi.mock("../../../src/chat/attach-entry.js", () => ({ createAttachEntry }));
vi.mock("../../../src/incidents/commands.js", () => ({
  createIncidentCommands: () => incident,
}));
vi.mock("../../../src/briefs/oncall-command.js", () => ({ runOncallBrief }));
vi.mock("../../../src/sessions/commands.js", () => ({ createSessionCommands }));
vi.mock("../../../src/context/real-context-view.js", () => ({
  registerContextView,
  openFileAt: vi.fn(),
}));

import { createChatAttachments } from "../../../src/activation/chat-attachments.js";
import { registerIncidentCommands } from "../../../src/activation/incident-commands.js";
import { createServiceCaches } from "../../../src/activation/service-caches.js";
import { registerSideViews } from "../../../src/activation/side-views.js";
import { registerStoreCommands } from "../../../src/activation/store-commands.js";
import { createUnsupportedLatch } from "../../../src/rpc-errors.js";
import { captured, fakeCore } from "./helpers.js";

beforeEach(() => vi.clearAllMocks());

describe("attach entry wiring", () => {
  function setup(client?: unknown) {
    const f = fakeCore({ client, folders: ["/repo"] });
    let onEditor: () => void = () => {};
    let onClose: (d: unknown) => void = () => {};
    Object.assign(f.window, {
      onDidChangeActiveTextEditor: (listener: () => void) => {
        onEditor = listener;
        return { dispose: () => {} };
      },
    });
    Object.assign(f.workspace, {
      findFiles: vi.fn(async () => Array.from({ length: 5000 }, (_, i) => ({ fsPath: `/r/${i}` }))),
      openTextDocument: vi.fn(),
      onDidCloseTextDocument: (listener: (d: unknown) => void) => {
        onClose = listener;
        return { dispose: () => {} };
      },
    });
    const ctl = { attachments: () => [{ kind: "file", path: "a.ts" }, { kind: "selection" }] };
    const panel = { reveal: vi.fn(), postMessage: vi.fn() };
    const session = {
      panels: { current: () => panel },
      ensure: vi.fn(() => undefined),
      current: vi.fn((): unknown => undefined),
    };
    const made = createChatAttachments(f.core, session as never, undefined);
    const entry = createAttachEntry.mock.results.at(-1)?.value as {
      setActiveEditor: ReturnType<typeof vi.fn>;
      documentClosed: ReturnType<typeof vi.fn>;
    };
    const fire = { editor: () => onEditor(), close: (d: unknown) => onClose(d) };
    return { ...f, made, session, ctl, panel, entry, fire };
  }

  test("answers the attach path from the workspace, the panel and the session", async () => {
    const f = setup();
    const deps = captured(createAttachEntry);
    expect(deps["root"]?.()).toBe("/repo");
    expect(deps["attachedPaths"]?.()).toEqual([]);
    f.session.current.mockReturnValue(f.ctl);
    expect(deps["attachedPaths"]?.()).toEqual(["a.ts"]);
    expect(await deps["listFiles"]?.()).toHaveLength(5000);
    expect(f.log.info).toHaveBeenCalled();
    expect(await deps["realpath"]?.("/no/such")).toBeUndefined();
    expect(await deps["isDirectory"]?.("/no/such")).toBe(false);
    expect(deps["controller"]?.()).toBeUndefined();
    await deps["attachIndexItem"]?.({}, "s");
    deps["reveal"]?.({});
    deps["post"]?.({ type: "x" });
    deps["warn"]?.("w");
    deps["info"]?.("i");
    expect(f.panel.reveal).toHaveBeenCalled();
    expect(f.panel.postMessage).toHaveBeenCalledWith({ type: "x" });
    expect(f.window.showWarningMessage).toHaveBeenCalledWith("w");
    expect(f.window.showInformationMessage).toHaveBeenCalledWith("i", {});
    expect(deps["now"]?.()).toBeGreaterThan(0);
    expect(await deps["searchRanked"]?.("q", 1)).toBeUndefined();
  });

  test("index hits keep only the fields they carry", async () => {
    const bare = { indexPrimaryKey: "1", name: "n", service: "s" };
    const full = { ...bare, itemType: "pr", url: "u", semanticSnippet: "x" };
    setup({ searchRanked: async () => [bare, full] });
    expect(await captured(createAttachEntry)["searchRanked"]?.("q", 2)).toStrictEqual([bare, full]);
  });

  test("only file editors and file documents are tracked", () => {
    const f = setup();
    const file = { document: { uri: { scheme: "file" }, fileName: "/repo/a.ts" } };
    f.window.activeTextEditor = file;
    f.fire.editor();
    f.window.activeTextEditor = { document: { uri: { scheme: "git" }, fileName: "x" } };
    f.fire.editor();
    expect(f.entry.setActiveEditor.mock.calls).toEqual([["/repo/a.ts"]]);
    f.fire.close({ uri: { scheme: "file", fsPath: "/repo/a.ts" } });
    f.fire.close({ uri: { scheme: "untitled", fsPath: "u" } });
    expect(f.entry.documentClosed.mock.calls).toEqual([["/repo/a.ts"]]);
  });
});

describe("the On-call brief's open-incident list", () => {
  async function listOpen(client: unknown, latch = createUnsupportedLatch()): Promise<unknown> {
    const f = fakeCore({ client });
    registerIncidentCommands({
      core: f.core,
      commandUi: {} as never,
      latch,
      incidents: {} as never,
      versionGate: {} as never,
      egressGate: {} as never,
      runWithProgress: vi.fn() as never,
      firstDeclaredService: () => undefined,
    });
    await f.run("nimbus.brief.oncall");
    const deps = captured(runOncallBrief);
    expect(deps["connected"]?.()).toBe(client !== undefined);
    return await deps["listOpen"]?.();
  }

  test("answers with the records, or why there are none", async () => {
    expect(await listOpen(undefined)).toEqual({
      ok: false,
      reason: "Nimbus: not connected to the Gateway.",
    });
    expect(await listOpen({ incidentList: async () => ({ records: ["r"] }) })).toEqual({
      ok: true,
      records: ["r"],
    });
    const failed = await listOpen({
      incidentList: async () => {
        throw new Error("boom");
      },
    });
    expect(failed).toMatchObject({ ok: false });
    const latched = createUnsupportedLatch();
    latched.set("incident.list", "too old");
    expect(await listOpen({}, latched)).toEqual({ ok: false, reason: "too old" });
  });
});

describe("service caches", () => {
  test("read through the live client and drop together", async () => {
    const f = fakeCore({ client: {} });
    const caches = createServiceCaches(f.core);
    await Promise.allSettled([
      caches.oncall.get({ maxAgeMs: 0 }),
      caches.oncallService.get("s"),
      caches.cost.get("s", "14d"),
      caches.catalog.get(),
      caches.deployCheck.get("s" as never, "main"),
      caches.personCache.get("p"),
    ]);
    expect(() => caches.drop()).not.toThrow();
  });
});

describe("context panel wiring", () => {
  test("narrows the client and resolves a repository to its URN", async () => {
    const agentsWhyPeek = vi.fn();
    const searchRanked = vi.fn();
    let forge: unknown;
    const seen: unknown[] = [];
    const view = { dispose: vi.fn() };
    const make = (client: unknown) => {
      const f = fakeCore({ client });
      Object.assign(f.window, {
        registerTreeDataProvider: () => view,
        createTreeView: () => ({ ...view, visible: false, onDidChangeVisibility: () => view }),
      });
      Object.assign(f.commands, { registerCommand: () => view });
      Object.assign(f.connection, { onState: () => view });
      registerSideViews({
        core: f.core,
        views: {
          auditView: {},
          agentsView: {},
          indexView: {},
          sessionsView: {},
          workflowsView: {},
        } as never,
        feeds: { egressView: {} } as never,
        branch: {
          view: {},
          watcher: { current: () => ({ kind: "idle", reason: {} }) },
          handledStore: { marks: () => new Map() },
        } as never,
        status: { connectorsView: {}, connectorHealth: () => [] } as never,
        caches: {
          latch: {},
          oncallService: { get: (s: string) => seen.push(s) },
          cost: { get: (s: string, p: string) => seen.push(`${s}:${p}`) },
        } as never,
        forge: { gitApi: {}, forgeForRoot: async () => forge } as never,
        contextPanel: { set: vi.fn() } as never,
        editor: { themeIcon: vi.fn() } as never,
      });
      return captured(registerContextView) as unknown as {
        client(): { agentsWhyPeek(p: unknown): void; searchRanked(p: unknown): void } | undefined;
        services: {
          oncall: { get(s: string): void };
          cost: { get(s: string): void };
          repoUrn(root: string): Promise<string | undefined>;
        };
      };
    };
    expect(make(undefined).client()).toBeUndefined();
    const deps = make({ agentsWhyPeek, searchRanked });
    deps.client()?.agentsWhyPeek("p");
    deps.client()?.searchRanked("q");
    expect(agentsWhyPeek).toHaveBeenCalledWith("p");
    expect(searchRanked).toHaveBeenCalledWith("q");
    deps.services.oncall.get("api");
    deps.services.cost.get("api");
    expect(seen).toEqual(["api", "api:14d"]);
    expect(await deps.services.repoUrn("/repo")).toBeUndefined();
    forge = { service: "github", repo: "acme/api", host: "github.com" };
    expect(await deps.services.repoUrn("/repo")).toContain("acme/api");
  });
});

describe("session commands wiring", () => {
  test("reads the store and the panel, and saves Markdown as an untitled file", async () => {
    const f = fakeCore();
    Object.assign(f.commands, { registerCommand: () => ({ dispose: () => {} }) });
    const openUntitled = vi.fn(async () => () => "");
    const refresh = vi.fn();
    let streaming: unknown;
    registerStoreCommands({
      core: f.core,
      status: {} as never,
      session: { current: () => streaming } as never,
      sessionStore: { get: () => "s1" } as never,
      views: { sessionsView: { refresh } } as never,
      openers: { openUntitled } as never,
      workspaceRoot: () => undefined,
    });
    await f.run("rename", "node");
    expect(sessions.rename).toHaveBeenCalledWith("node");
    const deps = captured(createSessionCommands);
    expect(deps["currentSessionId"]?.()).toBe("s1");
    expect(deps["isReplying"]?.()).toBe(false);
    streaming = { isStreaming: () => true };
    expect(deps["isReplying"]?.()).toBe(true);
    await deps["openMarkdown"]?.("a.md", "# a");
    expect(openUntitled).toHaveBeenCalledWith({ fileName: "a.md", content: "# a" });
    deps["refresh"]?.();
    expect(refresh).toHaveBeenCalled();
    deps["noteTransportFailure"]?.("e");
    expect(f.connection.noteTransportFailure).toHaveBeenCalledWith("e");
    expect(deps["client"]?.()).toBeUndefined();
    expect(deps["now"]?.()).toBeGreaterThan(0);
  });
});
