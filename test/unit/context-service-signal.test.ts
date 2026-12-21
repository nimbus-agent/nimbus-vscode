import type { ServiceView } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import { serviceSection } from "../../src/context/service-signal.js";
import { SIGNAL_CATALOG, type SignalDeps } from "../../src/context/signals.js";
import { buildSnapshot } from "../../src/context/snapshot.js";
import type { CostRead } from "../../src/cost/cache.js";
import type { OncallRead } from "../../src/oncall/now-cache.js";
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

function build(
  result: CatalogResult,
  urn: string | null = "github:o/r",
  oncall?: (service: string) => Promise<OncallRead>,
  cost?: (service: string) => Promise<CostRead>,
) {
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
    services: {
      catalog,
      deploy,
      repoUrn,
      ...(oncall === undefined ? {} : { oncall: { get: oncall } }),
      ...(cost === undefined ? {} : { cost: { get: cost } }),
    },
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

const oncallOk = (status = "ok"): OncallRead => ({
  kind: "ok",
  at: 0,
  result: {
    status,
    asOfMs: 0,
    query: "x",
    resolvedVia: "binding",
    youAreOnCall: false,
    sources: [],
    shifts: [
      {
        source: "pagerduty",
        userName: "Dana",
        userEmail: null,
        policyName: null,
        scheduleName: null,
        level: 1,
        startMs: null,
        endMs: null,
        isMe: false,
        serviceNames: [],
        serviceIds: [],
      },
    ],
    next: [],
    known: [],
    gaps: [],
  },
});

describe("serviceSection on-call rows", () => {
  test("an on-call row after each of the first three services", async () => {
    const get = vi.fn(async () => oncallOk());
    const b = build(ok(["a", "b", "c", "d", "e"].map((i) => svc(i, false))), undefined, get);
    const s = await serviceSection(snap(), b.deps);
    expect(s.rows.map((r) => r.iconId)).toEqual([
      "server",
      "bell",
      "server",
      "bell",
      "server",
      "bell",
      "server",
      "server",
    ]);
    expect(get.mock.calls.map((c) => (c as unknown[])[0])).toEqual(["a", "b", "c"]);
    expect(s.rows[1]?.label).toBe("On call: Dana");
    expect(s.rows[1]?.action).toEqual({
      kind: "command",
      id: "nimbus.showOncallNowFor",
      args: [{ service: "a" }],
    });
    expect(s.rows[0]?.action).toEqual({ kind: "command", id: "nimbus.brief.ownership" });
    expect(s.transient).toBeUndefined();
  });

  test("on-call reads are counted apart from deploy checks", async () => {
    const get = vi.fn(async () => oncallOk());
    const b = build(
      ok([svc("a", false), svc("b", true), svc("c", true), svc("d", true), svc("e", true)]),
      undefined,
      get,
    );
    await serviceSection(snap(), b.deps);
    expect(get).toHaveBeenCalledTimes(3);
    expect(b.deployGet).toHaveBeenCalledTimes(3);
  });

  test("no row for no_data or unsupported", async () => {
    for (const read of [oncallOk("no_data"), { kind: "unsupported", message: "x" } as const]) {
      const b = build(ok([svc("a", false)]), undefined, async () => read);
      const s = await serviceSection(snap(), b.deps);
      expect(s.rows.map((r) => r.iconId)).toEqual(["server"]);
    }
  });

  test("a failed read is a row and makes the section transient", async () => {
    const b = build(ok([svc("a", false)]), undefined, async () => ({
      kind: "failed",
      message: "boom",
      code: undefined,
    }));
    const s = await serviceSection(snap(), b.deps);
    expect(s.rows[1]).toMatchObject({ label: "Couldn't read who is on call", iconId: "error" });
    expect(s.transient).toBe(true);
    expect(JSON.stringify(s)).not.toContain("boom");
  });

  test("-32602 gives no row and is not transient", async () => {
    const b = build(ok([svc("a", false)]), undefined, async () => ({
      kind: "failed",
      message: "bad",
      code: -32602,
    }));
    const s = await serviceSection(snap(), b.deps);
    expect(s.rows).toHaveLength(1);
    expect(s.transient).toBeUndefined();
  });
});

describe("serviceSection on-call wait", () => {
  test("a slow on-call read does not hold back the section", async () => {
    vi.useFakeTimers();
    try {
      const b = build(ok([svc("a", false)]), undefined, () => new Promise<OncallRead>(() => {}));
      const pending = serviceSection(snap(), b.deps);
      let settled = false;
      void pending.then(() => {
        settled = true;
      });
      for (let i = 0; i < 20 && !settled; i++) await vi.advanceTimersByTimeAsync(200);
      expect(settled).toBe(true);
      const s = await pending;
      expect(s.rows.map((r) => r.iconId)).toEqual(["server"]);
      expect(s.transient).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

const costOk = (): CostRead => ({
  kind: "ok",
  at: 0,
  result: {
    empty: false,
    target: { kind: "service", name: "a" },
    range: { fromDay: "2026-12-07", toDay: "2026-12-20", label: "last 14 days" },
    previous: { fromDay: "2026-11-23", toDay: "2026-12-06", label: "the 14 days before" },
    byCurrency: {
      USD: {
        current: 350,
        previous: 350,
        change: 0,
        changePct: 0,
        spikeDay: null,
        movers: [],
        moversTruncated: 0,
      },
    },
    services: ["a"],
    provisionalFrom: null,
    coverage: {},
    unassigned: {},
    freshness: [],
    excludedSources: [],
    notes: [],
    context: [],
    attribution: [],
  },
});

describe("serviceSection cost rows", () => {
  test("service, on-call, then cost; the cost row opens the cost tab", async () => {
    const cost = vi.fn(async () => costOk());
    const b = build(ok([svc("a", false)]), undefined, async () => oncallOk(), cost);
    const s = await serviceSection(snap(), b.deps);
    expect(s.rows.map((r) => r.iconId)).toEqual(["server", "bell", "graph"]);
    expect(s.rows[2]?.label).toBe("Cost (14 days): $350 · unchanged");
    expect(s.rows[2]?.action).toEqual({
      kind: "command",
      id: "nimbus.showCostFor",
      args: [{ service: "a" }],
    });
    expect(s.transient).toBeUndefined();
  });

  test("without on-call: service then cost", async () => {
    const b = build(ok([svc("a", false)]), undefined, undefined, async () => costOk());
    const s = await serviceSection(snap(), b.deps);
    expect(s.rows.map((r) => r.iconId)).toEqual(["server", "graph"]);
  });

  test("at most three cost reads", async () => {
    const cost = vi.fn(async () => costOk());
    const b = build(ok(["a", "b", "c", "d"].map((i) => svc(i, false))), undefined, undefined, cost);
    await serviceSection(snap(), b.deps);
    expect(cost.mock.calls.map((c) => (c as unknown[])[0])).toEqual(["a", "b", "c"]);
  });

  test("an id the Gateway would refuse is never sent", async () => {
    const cost = vi.fn(async () => costOk());
    const b = build(
      ok([svc("x".repeat(65), false), svc("a\u200b", false), svc("ok", false)]),
      undefined,
      undefined,
      cost,
    );
    await serviceSection(snap(), b.deps);
    expect(cost.mock.calls.map((c) => (c as unknown[])[0])).toEqual(["ok"]);
  });

  test("a failed read is a row and makes the section transient", async () => {
    const b = build(ok([svc("a", false)]), undefined, undefined, async () => ({
      kind: "failed",
      message: "boom",
    }));
    const s = await serviceSection(snap(), b.deps);
    expect(s.rows[1]).toMatchObject({ label: "Couldn't read the cost", iconId: "error" });
    expect(s.transient).toBe(true);
    expect(JSON.stringify(s)).not.toContain("boom");
  });

  test("cost reads start before the deploy checks settle", async () => {
    let releaseDeploy: () => void = () => undefined;
    const cost = vi.fn(async () => costOk());
    const b = build(ok([svc("a", true)]), undefined, undefined, cost);
    b.deployGet.mockImplementation(
      () =>
        new Promise((r) => {
          releaseDeploy = () => r({ kind: "not-configured" });
        }),
    );
    const pending = serviceSection(snap(), b.deps);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(cost).toHaveBeenCalledTimes(1);
    releaseDeploy();
    await pending;
  });

  test("a slow cost read leaves the line out, keeps the other rows, and is transient", async () => {
    vi.useFakeTimers();
    try {
      const b = build(
        ok([svc("a", false)]),
        undefined,
        async () => oncallOk(),
        () => new Promise<CostRead>(() => {}),
      );
      const pending = serviceSection(snap(), b.deps);
      let settled = false;
      void pending.then(() => {
        settled = true;
      });
      for (let i = 0; i < 20 && !settled; i++) await vi.advanceTimersByTimeAsync(200);
      expect(settled).toBe(true);
      const s = await pending;
      expect(s.rows.map((r) => r.iconId)).toEqual(["server", "bell"]);
      expect(s.transient).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
