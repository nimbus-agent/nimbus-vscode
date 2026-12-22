import { beforeEach, describe, expect, test, vi } from "vitest";

const createFlagHover = vi.hoisted(() => vi.fn(() => "flag-hover"));
const createPeekHover = vi.hoisted(() => vi.fn(() => "peek-hover"));
const disposable = vi.hoisted(() => () => ({ dispose: () => {} }));
const registerFlagsHover = vi.hoisted(() => vi.fn(disposable));
const registerWhyPeekHover = vi.hoisted(() => vi.fn(disposable));
const registerBranchHover = vi.hoisted(() => vi.fn(disposable));
vi.mock("../../../src/flags/flag-hover.js", () => ({ createFlagHover }));
vi.mock("../../../src/briefs/peek-hover.js", () => ({ createPeekHover }));
vi.mock("../../../src/flags/real-flags-hover.js", () => ({ registerFlagsHover }));
vi.mock("../../../src/briefs/real-hover.js", () => ({ registerWhyPeekHover }));
vi.mock("../../../src/branch/real-branch.js", () => ({
  registerBranchHover,
  createStepPresenter: vi.fn(),
}));

import { registerHovers } from "../../../src/activation/hovers.js";
import { captured, fakeCore } from "./helpers.js";

const forge = { service: "github", repo: "acme/api", host: "github.com" };

// Two services list the repository; only the first is declared in the catalog.
const services = [
  { id: "found", declared: false, repos: ["github:acme/api"], owners: [], codeowners: "found" },
  {
    id: "payments",
    declared: true,
    repos: ["github:acme/api"],
    owners: [{ value: "team-a", source: "catalog" }],
    codeowners: "found",
  },
  { id: "other", declared: true, repos: ["github:acme/web"], owners: [], codeowners: "found" },
];

interface Seed {
  client?: unknown;
  forge?: unknown;
  cached?: unknown;
  fetched?: unknown;
  override?: ReturnType<typeof vi.fn>;
}

function setup(seed: Seed = {}) {
  const f = fakeCore({ client: seed.client });
  const get = vi.fn(async () => seed.fetched);
  const card = vi.fn((_path: string, line: number) => (line === 1 ? "card" : undefined));
  registerHovers({
    core: f.core,
    egressRoots: () => ["/repo"],
    branch: { walk: { card }, repositories: () => [] } as never,
    forge: { forgeInRepos: () => seed.forge } as never,
    caches: { catalog: { peek: () => seed.cached, get }, flags: {} } as never,
    overrides: seed.override === undefined ? {} : { registerBranchHover: seed.override as never },
  });
  return { ...f, get, card };
}

beforeEach(() => vi.clearAllMocks());

describe("hovers", () => {
  test("registers the three, the review card answering from the walkthrough", () => {
    const f = setup();
    expect(f.ctx.subscriptions).toHaveLength(3);
    const lookup = registerBranchHover.mock.calls[0] as unknown as [
      (path: string, line: number) => unknown,
    ];
    expect(lookup[0]("/repo/a.ts", 1)).toBe("card");
    const override = vi.fn(() => ({ dispose: () => {} }));
    setup({ override });
    expect(override).toHaveBeenCalledTimes(1);
  });

  test("the flag hover reads the declared services of the file's repository", async () => {
    setup({ forge, cached: { services } });
    expect(await captured(createFlagHover)["servicesFor"]?.("/a.ts")).toEqual(["payments"]);
    setup({ forge, fetched: { kind: "ok", read: { services } } });
    expect(await captured(createFlagHover)["servicesFor"]?.("/a.ts")).toEqual(["payments"]);
  });

  test("the service line names the declared owner and counts the rest", () => {
    setup({ forge, cached: { services } });
    expect(captured(createPeekHover)["serviceLine"]?.("/a.ts")).toBe(
      "Service: payments — owners: team-a (catalog) · +1 more",
    );
  });

  test("with nothing to read the flag hover answers none, fetching a cold catalog", async () => {
    setup();
    expect(await captured(createFlagHover)["servicesFor"]?.("/a.ts")).toEqual([]);
    const f = setup({ forge, fetched: { kind: "error" } });
    expect(await captured(createFlagHover)["servicesFor"]?.("/a.ts")).toEqual([]);
    expect(f.get).toHaveBeenCalledTimes(1);
    setup({ forge, fetched: { kind: "ok", read: { services: [] } } });
    expect(await captured(createFlagHover)["servicesFor"]?.("/a.ts")).toEqual([]);
    const warm = setup({ forge, cached: { services: [] } });
    expect(await captured(createFlagHover)["servicesFor"]?.("/a.ts")).toEqual([]);
    expect(warm.get).not.toHaveBeenCalled();
  });

  test("a flag is shown only while connected", async () => {
    setup();
    const offline = captured(createFlagHover);
    expect(offline["enabled"]?.()).toBe(true);
    await expect(offline["show"]?.("k")).rejects.toThrow("not connected");
    const flagsShow = vi.fn(async () => "flag");
    setup({ client: { flagsShow } });
    const online = captured(createFlagHover);
    expect(await online["show"]?.("k")).toBe("flag");
    await online["settle"]?.(0);
    expect(online["now"]?.()).toBeGreaterThan(0);
  });

  test("blame peeks through the client, and yields where the card answers", async () => {
    setup();
    const offline = captured(createPeekHover);
    await expect(offline["peek"]?.({ ref: "a.ts", line: 0 })).rejects.toThrow("not connected");
    const agentsWhyPeek = vi.fn(async () => "why");
    setup({ client: { agentsWhyPeek } });
    const deps = captured(createPeekHover);
    expect(await deps["peek"]?.({ ref: "a.ts", line: 0 })).toBe("why");
    expect(deps["enabled"]?.()).toBe(true);
    expect(deps["relativise"]?.("/repo/src/a.ts")).toBe("src/a.ts");
    expect(deps["suppressed"]?.({ ref: "a.ts", line: 1 })).toBe(true);
    expect(deps["suppressed"]?.({ ref: "a.ts", line: 2 })).toBe(false);
    await deps["settle"]?.(0);
    expect(deps["now"]?.()).toBeGreaterThan(0);
  });

  test("the service line never waits: a cold catalog is filled for next time", () => {
    setup();
    expect(captured(createPeekHover)["serviceLine"]?.("/a.ts")).toBeUndefined();
    const cold = setup({ forge });
    expect(captured(createPeekHover)["serviceLine"]?.("/a.ts")).toBeUndefined();
    expect(cold.get).toHaveBeenCalledTimes(1);
    setup({ forge, cached: { services: [] } });
    expect(captured(createPeekHover)["serviceLine"]?.("/a.ts")).toBeUndefined();
  });
});
