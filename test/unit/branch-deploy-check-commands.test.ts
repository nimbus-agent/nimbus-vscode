import type { ServiceView } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import { createBranchView } from "../../src/branch/branch-view.js";
import { createDeclaredServices, openDeployCheck } from "../../src/branch/deploy-check-commands.js";
import type { BranchState } from "../../src/branch/state.js";
import type { CatalogRead, CatalogResult } from "../../src/services/catalog-cache.js";
import type { DeployCheck } from "../../src/services/deploy-check.js";

function svc(id: string, declared = true, repos = ["github:o/r"]): ServiceView {
  return {
    id,
    declared,
    sources: [],
    repos,
    owners: [],
    system: null,
    lifecycle: null,
    catalogRef: null,
    codeowners: "none",
    notes: [],
  };
}

const state = {
  kind: "ready",
  repoRoot: "/r",
  branch: "feat/x",
  forge: { service: "github", repo: "o/r", host: "github.com" },
  pr: undefined,
  prDraft: undefined,
  run: undefined,
  reviews: undefined,
  error: undefined,
  checkedAt: 0,
} as BranchState;

function deps(catalog: CatalogResult, check: DeployCheck = { kind: "not-configured" }) {
  const open = vi.fn(async () => {});
  const message = vi.fn();
  const get = vi.fn(async () => check);
  return {
    open,
    message,
    get,
    d: {
      catalog: { get: async () => catalog },
      deploy: { get },
      open,
      message,
      safeUrl: () => undefined,
    },
  };
}

const ok = (...s: ServiceView[]): CatalogResult => ({
  kind: "ok",
  read: { services: s, truncated: false },
});

describe("openDeployCheck", () => {
  it("re-reads the check and opens the titled Markdown", async () => {
    const t = deps(ok(svc("pay")), { kind: "not-configured" });
    await openDeployCheck(["pay", "feat/x"], t.d);
    expect(t.get).toHaveBeenCalledWith(expect.objectContaining({ id: "pay" }), "feat/x");
    expect(t.open).toHaveBeenCalledOnce();
    const [title, content] = t.open.mock.calls[0] as unknown as [string, string];
    expect(title).toBe("Deploy check \u2014 pay.md");
    expect(content).toContain("not configured for this service");
  });

  it("does nothing for bad arguments", async () => {
    const t = deps(ok(svc("pay")));
    await openDeployCheck(["pay"], t.d);
    expect(t.open).not.toHaveBeenCalled();
    expect(t.message).not.toHaveBeenCalled();
  });

  it.each([
    ["disconnected", { kind: "disconnected" } as CatalogResult, "couldn't read"],
    ["failed", { kind: "failed", message: "x" } as CatalogResult, "couldn't read"],
    ["missing", ok(svc("other")), "no longer in the catalog"],
    ["undeclared", ok(svc("pay", false)), "no longer in the catalog"],
  ])("messages rather than no-ops: %s", async (_n, catalog, text) => {
    const t = deps(catalog);
    await openDeployCheck(["pay", "feat/x"], t.d);
    expect(t.open).not.toHaveBeenCalled();
    expect(t.message).toHaveBeenCalledWith(expect.stringContaining(text));
  });
});

describe("createDeclaredServices", () => {
  it("keeps the last known list while the catalog is cold, and refills", () => {
    let read: CatalogRead | undefined = {
      services: [svc("pay"), svc("x", false), svc("z", true, ["github:a/b"])],
      truncated: false,
    };
    const get = vi.fn(async () => ({ kind: "disconnected" }) as CatalogResult);
    const declared = createDeclaredServices({ catalog: { peek: () => read, get } });
    expect(declared(state)?.map((s) => s.id)).toEqual(["pay"]);
    expect(get).not.toHaveBeenCalled();
    read = undefined;
    expect(declared(state)?.map((s) => s.id)).toEqual(["pay"]);
    expect(get).toHaveBeenCalledOnce();
  });

  it("forgets the last known list on clear, so a cold catalog shows no group", () => {
    let read: CatalogRead | undefined = { services: [svc("pay")], truncated: false };
    const get = vi.fn(async () => ({ kind: "disconnected" }) as CatalogResult);
    const declared = createDeclaredServices({ catalog: { peek: () => read, get } });
    expect(declared(state)?.map((s) => s.id)).toEqual(["pay"]);
    declared.clear();
    read = undefined;
    expect(declared(state)).toBeUndefined();
  });

  it("is undefined when never known, and [] for a non-ready state", () => {
    const get = vi.fn(async () => ({ kind: "disconnected" }) as CatalogResult);
    const declared = createDeclaredServices({ catalog: { peek: () => undefined, get } });
    expect(declared(state)).toBeUndefined();
    expect(declared({ kind: "idle", reason: { kind: "no-repo" }, checkedAt: 0 })).toEqual([]);
  });
});

describe("Deploy group expansion", () => {
  it("uses the list captured at render, even if the source empties", async () => {
    let list: readonly ServiceView[] | undefined = [svc("pay")];
    const check = vi.fn(async (): Promise<DeployCheck> => ({ kind: "not-configured" }));
    const v = createBranchView({
      connection: {
        current: () => ({ kind: "connected" }) as never,
        onState: () => ({ dispose() {} }),
      },
      watcher: { current: () => state },
      deployCheck: { declaredServices: () => list, check },
    });
    const group = (await v.getChildren(undefined)).find(
      (r) => r.id === "nimbus.branch.deployCheck",
    );
    if (group === undefined) throw new Error("no group");
    list = undefined;
    const kids = await v.getChildren(group);
    expect(kids.map((k) => k.label)).toEqual(["pay"]);
    expect(check).toHaveBeenCalledOnce();
    v.dispose();
  });
});
