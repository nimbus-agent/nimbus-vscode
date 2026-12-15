import type { ServiceView } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";

import {
  ALL_SERVICES_LABEL,
  type ExcellenceScope,
  excellenceMeta,
  excellenceParams,
  excellenceScopeItems,
  excellenceWindowItems,
  TEAM_LIMIT,
} from "../../src/briefs/excellence-input.js";

function svc(id: string, owners: string[] = [], declared = true): ServiceView {
  return {
    id,
    declared,
    sources: [],
    repos: [],
    owners: owners.map((value) => ({ value, source: "codeowners" })),
    system: null,
    lifecycle: null,
    catalogRef: null,
    codeowners: "found",
    notes: [],
  } as unknown as ServiceView;
}

const labels = (items: ReturnType<typeof excellenceScopeItems>): string[] =>
  items.map((i) => i.label);
const teams = (items: ReturnType<typeof excellenceScopeItems>): string[] =>
  items.flatMap((i) => (i.scope?.kind === "team" ? [i.scope.team] : []));

describe("excellenceScopeItems", () => {
  test("all declared services first, with the all scope", () => {
    const items = excellenceScopeItems({ ok: true, repo: [], all: [] });
    expect(items).toHaveLength(1);
    expect(items[0]?.label).toBe(ALL_SERVICES_LABEL);
    expect(items[0]?.scope).toEqual({ kind: "all" });
  });

  test("repository first, other services next, undeclared and unparseable never", () => {
    const items = excellenceScopeItems({
      ok: true,
      repo: [svc("pay"), svc("nope", [], false)],
      all: [svc("pay"), svc("ledger"), svc("hidden", [], false), svc("x".repeat(65))],
    });
    expect(labels(items)).toEqual([
      ALL_SERVICES_LABEL,
      "Declared services in this repository",
      "pay",
      "Other declared services",
      "ledger",
    ]);
    expect(items[2]?.scope).toEqual({ kind: "service", service: "pay" });
  });

  test("a service in both lists appears once, under the repository", () => {
    const items = excellenceScopeItems({ ok: true, repo: [svc("pay")], all: [svc("pay")] });
    expect(labels(items).filter((l) => l === "pay")).toHaveLength(1);
    expect(labels(items)).not.toContain("Other declared services");
  });

  test("no repository services omits that separator", () => {
    const items = excellenceScopeItems({ ok: true, repo: [], all: [svc("ledger")] });
    expect(labels(items)).toEqual([ALL_SERVICES_LABEL, "Other declared services", "ledger"]);
  });

  test("teams: deduped per service, ordered, counted", () => {
    const items = excellenceScopeItems({
      ok: true,
      repo: [],
      all: [
        svc("a", ["@payments", "@payments"]),
        svc("b", ["@payments", "group:default/payments"]),
      ],
    });
    expect(labels(items)).toContain("Teams, from the service catalog's owners");
    expect(teams(items)).toEqual(["@payments", "group:default/payments"]);
    const t = items.find((i) => i.scope?.kind === "team");
    expect(t?.description).toBe("owns 2 services");
  });

  test("one service reads singular", () => {
    const items = excellenceScopeItems({ ok: true, repo: [], all: [svc("a", ["@solo"])] });
    expect(items.find((i) => i.scope?.kind === "team")?.description).toBe("owns 1 service");
  });

  test("owners that are not teams are never offered", () => {
    const bad = [
      "alice@acme.com",
      "Alice <alice@acme.com>",
      "",
      " @payments",
      "a\nb",
      "x".repeat(257),
    ];
    const items = excellenceScopeItems({ ok: true, repo: [], all: [svc("a", bad)] });
    expect(teams(items)).toEqual([]);
    expect(labels(items)).not.toContain("Teams, from the service catalog's owners");
    expect(JSON.stringify(items)).not.toContain("acme.com");
  });

  test("at most 50 teams", () => {
    const owners = Array.from({ length: 60 }, (_, i) => `@t${String(i).padStart(2, "0")}`);
    const items = excellenceScopeItems({ ok: true, repo: [], all: [svc("a", owners)] });
    expect(teams(items)).toHaveLength(TEAM_LIMIT);
  });

  test("a codicon in an owner cannot render", () => {
    const items = excellenceScopeItems({ ok: true, repo: [], all: [svc("a", ["$(alert) ops"])] });
    const t = items.find((i) => i.scope?.kind === "team");
    expect(t?.label).toContain("\\$(");
    expect(t?.label.replace("\\$(", "")).not.toContain("$(");
  });

  test("a failed list shows its reason, then only all", () => {
    const items = excellenceScopeItems({ ok: false, reason: "no $(x) catalog" });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: -1 });
    expect(items[0]?.label).toBe("Services could not be listed — no \\$(x) catalog");
    expect(items[1]?.label).toBe(ALL_SERVICES_LABEL);
    expect(items[1]?.scope).toEqual({ kind: "all" });
  });

  test("every non-separator has a scope", () => {
    const items = excellenceScopeItems({
      ok: true,
      repo: [svc("pay", ["@p"])],
      all: [svc("pay", ["@p"])],
    });
    for (const i of items) {
      if (i.kind === -1) expect(i.scope).toBeUndefined();
      else expect(i.scope).toBeDefined();
    }
  });
});

describe("window, params and meta", () => {
  const [d30, d7, d90] = excellenceWindowItems();
  test("windows", () => {
    expect(d30).toMatchObject({
      label: "Last 30 days",
      description: "the Gateway's default",
      window: "30 days",
    });
    expect(d30 && "windowDays" in d30).toBe(false);
    expect(d7).toMatchObject({ label: "Last 7 days", windowDays: 7, window: "7 days" });
    expect(d90).toMatchObject({ label: "Last 90 days", windowDays: 90, window: "90 days" });
  });

  test("only the default window has a description", () => {
    expect(excellenceWindowItems().map((w) => w.description)).toEqual([
      "the Gateway's default",
      undefined,
      undefined,
    ]);
  });

  test("params never hold both scopes", () => {
    if (!d30 || !d7 || !d90) throw new Error("windows");
    expect(excellenceParams({ kind: "all" }, d30)).toEqual({});
    expect(excellenceParams({ kind: "service", service: "pay" }, d7)).toEqual({
      service: "pay",
      windowDays: 7,
    });
    expect(excellenceParams({ kind: "team", team: "@p" }, d90)).toEqual({
      team: "@p",
      windowDays: 90,
    });
  });

  test("meta", () => {
    if (!d30 || !d7) throw new Error("windows");
    const m = (s: ExcellenceScope, w = d30) => excellenceMeta(s, w);
    expect(m({ kind: "all" })).toEqual({
      action: "How are our services doing? (agents.excellence)",
      files: [],
      inputs: ["scope: all declared services", "window: 30 days"],
      omissions: [],
    });
    expect(m({ kind: "service", service: "pay" }, d7).inputs).toEqual([
      "scope: service pay",
      "window: 7 days",
    ]);
    expect(m({ kind: "team", team: "@p" }).inputs?.[0]).toBe("scope: team @p");
  });
});
