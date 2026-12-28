// The built-in brief and connector commands reaching the Gateway.

import { describe, expect, test, vi } from "vitest";
import { activateWithDeps } from "../../../src/extension.js";
import { cmd, flush, makeFixture, teardown, waitForConnect } from "./activation-fixture.js";
import { type ClientLike, disconnectedClient, makeFakeClient } from "./fake-gateway-client.js";
import { BRIEF_BASE, onViewChange } from "./wiring-probes.js";

describe("brief command wiring", () => {
  test("a brief while disconnected reports it and sends nothing", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.brief.huddle")();
    expect(f.errorMessages).toEqual(["Nimbus: not connected to the Gateway."]);
    expect(f.openedDocs).toEqual([]);
    expect(f.warnMessages).toEqual([]); // no pre-flight modal for a send that cannot happen
    teardown(f);
  });

  const whyFor = (p: { ref: string; line?: number }) => ({
    ...BRIEF_BASE,
    kind: "why",
    query: { ref: p.ref, line: p.line ?? null },
    subject: null,
    findings: [],
  });

  test("Why? on a real file asks about the cursor line, repo-relative and one-based", async () => {
    const agentsWhy = vi.fn(async (p: { ref: string; line?: number }) => whyFor(p));
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      activeEditor: { text: "x", fileName: "/home/dev/proj/src/a.ts", line: 9 },
      openClient: makeFakeClient({ agentsWhy } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.brief.why")();
    expect(agentsWhy).toHaveBeenCalledWith({ ref: "src/a.ts", line: 10 });
    expect(f.openedDocs).toEqual([
      { title: "Nimbus — Why is this here?.md", content: "No history found for `src/a.ts:10`." },
    ]);
  });

  test("a hover link's target wins over the editor; a malformed one falls back to it", async () => {
    const agentsWhy = vi.fn(async (p: { ref: string; line?: number }) => whyFor(p));
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      activeEditor: { text: "x", fileName: "/home/dev/proj/src/a.ts", line: 9 },
      openClient: makeFakeClient({ agentsWhy } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.brief.why")({ ref: "src/b.ts", line: 3 });
    await cmd(f, "nimbus.brief.why")({ ref: "src/b.ts" }); // no line: not a target
    await cmd(f, "nimbus.brief.why")("src/b.ts:3"); // not an object at all
    expect(agentsWhy.mock.calls.map((c) => c[0])).toEqual([
      { ref: "src/b.ts", line: 4 },
      { ref: "src/a.ts", line: 10 },
      { ref: "src/a.ts", line: 10 },
    ]);
  });

  test("conflicts renders each collision's age against the real clock", async () => {
    const agentsConflicts = vi.fn(async (p: { file: string }) => ({
      ...BRIEF_BASE,
      kind: "conflict",
      query: { file: p.file },
      startEntityId: null,
      collisions: [
        {
          peerId: "p1",
          who: "Sam",
          service: "github",
          collisionType: "open_pr",
          title: "Rework session refresh",
          snippet: "",
          modifiedAt: Date.now() - 2 * 3_600_000,
        },
      ],
    }));
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      activeEditor: { text: "x", fileName: "/home/dev/proj/src/a.ts" },
      openClient: makeFakeClient({ agentsConflicts } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.brief.conflicts")();
    expect(f.openedDocs[0]?.content).toContain("**Sam** — pull request in github, 2h ago");
  });

  test("pre-flight prefills the namespace from nimbus.briefs.defaultNamespace", async () => {
    const agentsPreflight = vi.fn(async (p: { ref: string; namespace: string }) => ({
      ...BRIEF_BASE,
      kind: "preflight",
      query: { ref: p.ref, namespace: p.namespace },
      downstreams: [],
      anyFailed: false,
      anyIncomplete: false,
    }));
    const f = makeFixture({
      cfg: { "briefs.defaultNamespace": "billing" },
      inputBoxAnswers: ["release-1.4", "billing"],
      openClient: makeFakeClient({ agentsPreflight } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.brief.preflight")();
    const prompts = (f.deps.window.showInputBox as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect((prompts[1]?.[0] as { value?: string } | undefined)?.value).toBe("billing");
    expect(agentsPreflight).toHaveBeenCalledWith({ ref: "release-1.4", namespace: "billing" });
  });
});

describe("connector command wiring", () => {
  const ROW = {
    label: "github",
    contextValue: "nimbus.connector.active",
    payload: { serviceId: "github", itemCount: 3 },
  };

  test("a connector command acts on its row and refreshes the Connectors view", async () => {
    const connectorPause = vi.fn(async () => ({ ok: true }));
    const f = makeFixture({
      openClient: makeFakeClient({ connectorPause } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    const changed = onViewChange(f, "nimbus.connectorsView");
    await cmd(f, "nimbus.pauseConnector")(ROW);
    await flush();
    expect(connectorPause).toHaveBeenCalledWith({ serviceId: "github" });
    expect(f.infoMessages).toContain("Pausing github: done");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  test("Refresh Connectors repaints the view without calling the Gateway", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    const changed = onViewChange(f, "nimbus.connectorsView");
    cmd(f, "nimbus.refreshConnectors")();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  test("a pushed connector-config change refreshes the view once, debounced", async () => {
    let pushChange = (): void => undefined;
    const f = makeFixture({
      openClient: makeFakeClient({
        subscribeConnectorConfigChanged: (cb: () => void) => {
          pushChange = cb;
          return { dispose: () => undefined };
        },
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    const changed = onViewChange(f, "nimbus.connectorsView");
    vi.useFakeTimers();
    try {
      pushChange();
      pushChange(); // a burst collapses into one refresh
      expect(changed).not.toHaveBeenCalled();
      vi.advanceTimersByTime(250);
      expect(changed).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
