import type { ServiceView } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import { serviceSection } from "../../src/context/service-signal.js";
import { SIGNAL_CATALOG, type SignalDeps } from "../../src/context/signals.js";
import { buildSnapshot } from "../../src/context/snapshot.js";
import type { CatalogCache, CatalogResult } from "../../src/services/catalog-cache.js";
import type { DeployCheck, DeployCheckCache } from "../../src/services/deploy-check.js";

const svc = (id: string, declared: boolean): ServiceView =>
  ({
    id,
    declared,
    owners: [],
    codeowners: "none",
    repos: ["github:o/r"],
  }) as unknown as ServiceView;

const editor = {
  path: "src/a.ts",
  scheme: "file",
  languageId: "typescript",
  line: 0,
  selection: "",
  isDirty: false,
};
const git = { branch: "feat", changedPaths: undefined, repoRoot: "/w" };
const snap = (g: typeof git | undefined = git) =>
  buildSnapshot({ generation: 1, editor, ...(g === undefined ? {} : { git: g }) });

function build(result: CatalogResult, urn: string | null = "github:o/r") {
  const deployGet = vi.fn(async (): Promise<DeployCheck> => ({ kind: "not-configured" }));
  const catalog: CatalogCache = {
    get: vi.fn(async () => result),
    peek: () => undefined,
    clear: () => {},
    onDidFill: () => ({ dispose: () => {} }),
  };
  const deploy: DeployCheckCache = {
    get: deployGet as unknown as DeployCheckCache["get"],
    invalidate: () => {},
    clear: () => {},
  };
  const repoUrn = vi.fn(async () => urn ?? undefined);
  const deps: SignalDeps = {
    client: () => undefined,
    now: () => 0,
    searchLimit: () => 5,
    connectorHealth: () => ({ count: 0, names: [] }),
    services: { catalog, deploy, repoUrn },
  };
  return { deps, catalog, deployGet, repoUrn };
}
const ok = (services: ServiceView[], truncated = false): CatalogResult => ({
  kind: "ok",
  read: { services, truncated },
});

describe("serviceSection", () => {
  test("no file: empty, no calls", async () => {
    const b = build(ok([]));
    const s = await serviceSection(buildSnapshot({ generation: 1 }), b.deps);
    expect(s.rows).toEqual([]);
    expect(b.repoUrn).not.toHaveBeenCalled();
    expect(b.catalog.get).not.toHaveBeenCalled();
  });

  test("no urn: one explanatory empty state", async () => {
    const b = build(ok([]), null);
    const s = await serviceSection(snap(), b.deps);
    expect(s.empty).toBe("No service in the catalog for this repository");
    expect(b.catalog.get).not.toHaveBeenCalled();
  });

  test("rows by ownersLine; declared gets a deploy detail, catalog-only none", async () => {
    const b = build(ok([svc("b", false), svc("a", true)]));
    const s = await serviceSection(snap(), b.deps);
    expect(s.rows.map((r) => r.label)).toEqual(["a — no owner recorded", "b — no owner recorded"]);
    expect(s.rows[0]?.detail).toBe("Deploy check: not configured for this service");
    expect(s.rows[1]?.detail).toBeUndefined();
    expect(b.deployGet).toHaveBeenCalledTimes(1);
    expect(b.deployGet).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), "feat");
    expect(s.rows[0]?.action).toEqual({ kind: "command", id: "nimbus.brief.ownership" });
  });

  test("six matches: five rows plus +1 more", async () => {
    const b = build(ok(["a", "b", "c", "d", "e", "f"].map((i) => svc(i, false))));
    const s = await serviceSection(snap(), b.deps);
    expect(s.rows.map((r) => r.label).slice(5)).toEqual(["+1 more"]);
    expect(s.rows).toHaveLength(6);
  });

  test("five declared: only three deploy checks", async () => {
    const b = build(ok(["a", "b", "c", "d", "e"].map((i) => svc(i, true))));
    await serviceSection(snap(), b.deps);
    expect(b.deployGet).toHaveBeenCalledTimes(3);
  });

  test("truncated catalog adds a last row", async () => {
    const b = build(ok([svc("a", false)], true));
    const s = await serviceSection(snap(), b.deps);
    expect(s.rows.at(-1)?.label).toBe(
      "The service list was cut at 1,000; this repository's service may be missing",
    );
  });

  test("no branch: no deploy call", async () => {
    const b = build(ok([svc("a", true)]));
    await serviceSection(snap({ ...git, branch: undefined } as unknown as typeof git), b.deps);
    expect(b.deployGet).not.toHaveBeenCalled();
  });

  test("failed is transient; disconnected is the placeholder", async () => {
    const f = await serviceSection(snap(), build({ kind: "failed", message: "boom" }).deps);
    expect(f.transient).toBe(true);
    expect(f.rows.map((r) => r.label)).toEqual(["Couldn't read the service catalog"]);
    expect(JSON.stringify(f)).not.toContain("boom");
    const d = await serviceSection(snap(), build({ kind: "disconnected" }).deps);
    expect(d.empty).toBe("Needs the Nimbus Gateway.");
    expect(d.transient).toBe(true);
  });
});

describe("serviceSection on an older Gateway", () => {
  test("unsupported is one plain, non-transient row", async () => {
    const u = await serviceSection(snap(), build({ kind: "unsupported" }).deps);
    expect(u.rows).toEqual([{ label: "This Gateway has no service catalog" }]);
    expect(u.transient).toBeUndefined();
    expect(u.empty).toBeUndefined();
  });
});

describe("SIGNAL_CATALOG service entry", () => {
  test("needs the Gateway and is never cached by key", () => {
    const spec = SIGNAL_CATALOG.find((s) => s.id === "service");
    expect(spec?.needsGateway).toBe(true);
    expect(spec?.cacheKey(snap())).toBeUndefined();
    expect(SIGNAL_CATALOG.map((s) => s.id).indexOf("service")).toBe(
      SIGNAL_CATALOG.map((s) => s.id).indexOf("git") + 1,
    );
  });
});
