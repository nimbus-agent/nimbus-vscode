// Open Referenced Item, and the caches that a reconnect clears.

import { describe, expect, test, vi } from "vitest";
import { activateWithDeps } from "../../../src/extension.js";
import type { GitRepositoryLike } from "../../../src/scm/git-types.js";
import { cmd, flush, makeFixture, teardown, waitForConnect } from "./activation-fixture.js";
import { type ClientLike, makeFakeClient } from "./fake-gateway-client.js";

describe("Open Referenced Item wiring", () => {
  // Just enough of a repository for the forge lookup; the branch watcher also
  // sees it, so it carries the calls the watcher makes too.
  const repoAt = (rootPath: string, fetchUrl: string): GitRepositoryLike =>
    ({
      rootPath,
      remotes: () => [{ name: "origin", fetchUrl }],
      upstreamRemote: () => undefined,
      branch: () => "main",
      onDidChange: () => ({ dispose: () => undefined }),
    }) as unknown as GitRepositoryLike;

  test("nimbus.openReference is registered and returns its promise", async () => {
    const f = makeFixture({});
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const result = cmd(f, "nimbus.openReference")();
      expect(result).toBeInstanceOf(Promise);
      await result;
    } finally {
      teardown(f);
    }
  });

  test("a #n resolves against the active file's repository remote", async () => {
    const itemsResolveRef = vi.fn(async () => ({ found: false as const }));
    const f = makeFixture({
      openClient: makeFakeClient({ itemsResolveRef } as never),
      activeEditor: {
        text: "// fixes #42",
        empty: true,
        character: 10,
        fileName: "/w/proj/src/a.ts",
        languageId: "typescript",
      },
    });
    f.deps.git = async () => ({
      repositories: () => [repoAt("/w/proj", "git@github.com:acme/widgets.git")],
      onDidOpenRepository: () => ({ dispose: () => undefined }),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.openReference")();
      expect(itemsResolveRef).toHaveBeenCalledWith({
        number: 42,
        service: "github",
        repo: "acme/widgets",
        type: "pr",
      });
      expect(f.infoMessages).toContain("No pull request #42 in the local index for acme/widgets.");
    } finally {
      teardown(f);
    }
  });

  test("disconnected, it says so", async () => {
    const f = makeFixture({
      activeEditor: { text: "// fixes #42", character: 10 },
      openClient: async () => {
        throw new Error("no gateway");
      },
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.openReference")();
      expect(f.warnMessages).toContain("Nimbus: not connected to the Gateway.");
    } finally {
      teardown(f);
    }
  });
});

describe("service catalog refresh and reconnect", () => {
  const servicesClient = (servicesList: ReturnType<typeof vi.fn>) =>
    makeFakeClient({ servicesList } as unknown as Partial<ClientLike>);
  // openDeployCheck is a catalog consumer that needs no editor or git state.
  const readCatalog = async (f: ReturnType<typeof makeFixture>): Promise<void> => {
    await cmd(f, "nimbus.branch.openDeployCheck")("checkout", "main");
  };

  test("a reconnect drops the catalog: one extra servicesList afterwards", async () => {
    const servicesList = vi.fn(async () => ({ services: [], matched: 0 }));
    const f = makeFixture({ openClient: servicesClient(servicesList) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await readCatalog(f);
      await readCatalog(f);
      expect(servicesList).toHaveBeenCalledTimes(1);
      await cmd(f, "nimbus.reconnect")();
      await flush();
      await readCatalog(f);
      expect(servicesList).toHaveBeenCalledTimes(2);
    } finally {
      teardown(f);
    }
  });

  test("nimbus.refreshServices is registered and clears the catalog", async () => {
    const servicesList = vi.fn(async () => ({ services: [], matched: 0 }));
    const f = makeFixture({ openClient: servicesClient(servicesList) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await readCatalog(f);
      expect(servicesList).toHaveBeenCalledTimes(1);
      await cmd(f, "nimbus.refreshServices")();
      await flush();
      await readCatalog(f);
      expect(servicesList).toHaveBeenCalledTimes(2);
    } finally {
      teardown(f);
    }
  });
});

describe("Show IaC Drift and reconnect", () => {
  test("a reconnect forgets a latched unsupported and asks the Gateway again", async () => {
    const iacDriftLatest = vi.fn(async () => {
      throw Object.assign(new Error("Method not found"), { code: -32601 });
    });
    const f = makeFixture({
      openClient: makeFakeClient({ iacDriftLatest } as unknown as Partial<ClientLike>),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.showIacDrift")();
      await cmd(f, "nimbus.showIacDrift")();
      const before = iacDriftLatest.mock.calls.length;
      await cmd(f, "nimbus.reconnect")();
      await flush();
      await cmd(f, "nimbus.showIacDrift")();
      expect(iacDriftLatest.mock.calls.length).toBeGreaterThan(before);
    } finally {
      teardown(f);
    }
  });
});
