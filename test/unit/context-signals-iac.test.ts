import type { IacDriftFinding } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import { iacSection } from "../../src/context/iac-signal.js";
import { SIGNAL_CATALOG, type SignalDeps } from "../../src/context/signals.js";
import { buildSnapshot } from "../../src/context/snapshot.js";
import type { IacDriftCache, IacDriftRead } from "../../src/iac/drift-cache.js";
import { iacRowLabel } from "../../src/iac/render.js";

const finding = (workdir: string, status = "drift"): IacDriftFinding =>
  ({
    workdir,
    status,
    driftCount: 2,
    plannedChanges: null,
    checkedAt: 0,
  }) as unknown as IacDriftFinding;

const editor = {
  path: "infra/main.tf",
  scheme: "file",
  languageId: "terraform",
  line: 0,
  selection: "",
  isDirty: false,
  fileDir: "/w/infra",
};
const snap = (fileDir: string | undefined = "/w/infra") =>
  buildSnapshot({
    generation: 1,
    editor: { ...editor, ...(fileDir === undefined ? {} : { fileDir }) },
  });

function build(read: IacDriftRead, realDir: string | null = "/w/infra") {
  const cache: IacDriftCache = { get: vi.fn(async () => read), clear: () => {} };
  const deps: SignalDeps = {
    client: () => undefined,
    now: () => 1000,
    searchLimit: () => 5,
    connectorHealth: () => ({ count: 0, names: [] }),
    iac: { cache, realDir: vi.fn(async () => realDir ?? undefined), platform: "linux" },
  };
  return { deps, cache };
}

describe("iacSection", () => {
  test("a matching workdir yields one labelled row that opens the drift tab", async () => {
    const f = finding("/w/infra");
    const s = await iacSection(snap(), build({ kind: "ok", findings: [f] }).deps);
    expect(s.rows).toEqual([
      {
        label: iacRowLabel(f, true, 1000),
        iconId: "cloud",
        action: { kind: "command", id: "nimbus.showIacDrift" },
      },
    ]);
    expect(s.transient).toBeUndefined();
  });

  test.each([
    ["no match", { kind: "ok", findings: [finding("/elsewhere")] }],
    ["empty findings", { kind: "ok", findings: [] }],
    ["failed", { kind: "failed", message: "x" }],
    ["unsupported", { kind: "unsupported", message: "x" }],
  ] as const)("%s renders nothing", async (_n, read) => {
    const s = await iacSection(snap(), build(read).deps);
    expect(s.rows).toEqual([]);
    expect(s.suppressWhenEmpty).toBe(true);
    expect(s.transient).toBeUndefined();
  });

  test("an unresolvable directory renders nothing", async () => {
    const s = await iacSection(
      snap(),
      build({ kind: "ok", findings: [finding("/w/infra")] }, null).deps,
    );
    expect(s.rows).toEqual([]);
    expect(s.suppressWhenEmpty).toBe(true);
  });

  test("disconnected is transient and suppressed", async () => {
    const s = await iacSection(snap(), build({ kind: "disconnected" }).deps);
    expect(s).toMatchObject({ rows: [], transient: true, suppressWhenEmpty: true });
  });

  test("deps.iac absent is transient and suppressed", async () => {
    const { deps } = build({ kind: "disconnected" });
    const { iac: _omit, ...rest } = deps;
    const s = await iacSection(snap(), rest);
    expect(s).toMatchObject({ rows: [], transient: true, suppressWhenEmpty: true });
  });
});

describe("the iac catalog entry", () => {
  const spec = SIGNAL_CATALOG.find((s) => s.id === "iac");
  test("sits after service and is Gateway-backed, suppressed, uncached", () => {
    const ids = SIGNAL_CATALOG.map((s) => s.id);
    expect(ids.indexOf("iac")).toBe(ids.indexOf("service") + 1);
    expect(spec?.needsGateway).toBe(true);
    expect(spec?.suppressWhenEmpty).toBe(true);
    expect(spec?.cacheKey(snap())).toBeUndefined();
  });
  test("applies only to Terraform files", () => {
    expect(spec?.applies?.(snap())).toBe(true);
    const ts = buildSnapshot({
      generation: 1,
      editor: { ...editor, path: "a.ts", languageId: "typescript" },
    });
    expect(spec?.applies?.(ts)).toBe(false);
    expect(spec?.applies?.(buildSnapshot({ generation: 1 }))).toBe(false);
  });
});
