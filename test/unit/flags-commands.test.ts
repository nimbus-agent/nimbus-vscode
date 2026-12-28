import type { FlagsListResult, ServiceView } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import { type ShowFlagsDeps, showFlags } from "../../src/flags/commands.js";

const svc = (id: string, declared = true): ServiceView =>
  ({ id, declared }) as unknown as ServiceView;
const empty = (): FlagsListResult => ({
  flags: [],
  matched: 0,
  report: { stale: 0, fresh: 0, unverifiable: 0, cannotJudge: {}, archived: 0, notApplicable: 0 },
  staleAfterDays: 90,
});

type Item = { label: string; service?: string };
function setup(o: {
  services?: ShowFlagsDeps["services"];
  list?: (p: unknown) => Promise<FlagsListResult>;
  connected?: boolean;
  pick?: (items: readonly Item[]) => Item | undefined;
}) {
  const flagsList = vi.fn(o.list ?? (async () => empty()));
  const opened: string[] = [];
  const shown: string[] = [];
  const labels: string[][] = [];
  const deps: ShowFlagsDeps = {
    client: () => (o.connected === false ? undefined : { flagsList }),
    services: o.services ?? (async () => undefined),
    window: {
      showQuickPick: async <T extends { label: string }>(items: readonly T[]) => {
        labels.push(items.map((i) => i.label));
        const choose = o.pick ?? ((i: readonly Item[]) => i[i.length - 1]);
        return choose(items) as T | undefined;
      },
      showErrorMessage: (m) => void shown.push(m),
      showInformationMessage: (m) => void shown.push(m),
    },
    open: async (t, c) => void opened.push(`${t}\n${c}`),
    safeUrl: () => undefined,
  };
  return { deps, flagsList, opened, shown, labels };
}

describe("showFlags", () => {
  it("offers All flags even with no catalog, and lists with no service", async () => {
    const s = setup({});
    await showFlags(s.deps);
    expect(s.labels[0]).toEqual(["All flags"]);
    expect(s.flagsList).toHaveBeenCalledWith({ limit: 500 });
    expect(s.opened).toHaveLength(1);
  });
  it("orders repo services, other declared services, then All flags; skips undeclared", async () => {
    const s = setup({
      services: async () => ({
        repo: [svc("a"), svc("u", false)],
        all: [svc("a"), svc("b"), svc("u", false)],
      }),
      pick: (i) => i[1],
    });
    await showFlags(s.deps);
    expect(s.labels[0]).toEqual(["a", "b", "All flags"]);
    expect(s.flagsList).toHaveBeenCalledWith({ service: "b", limit: 500 });
  });
  it("gives a plain message for -32602", async () => {
    const s = setup({
      services: async () => ({ repo: [svc("a")], all: [svc("a")] }),
      pick: (i) => i[0],
      list: async () => {
        throw Object.assign(new Error("raw"), { code: -32602 });
      },
    });
    await showFlags(s.deps);
    expect(s.opened).toHaveLength(0);
    expect(s.shown[0]).toMatch(/no feature flags/i);
    expect(s.shown[0]).not.toContain("raw");
  });
  it("does nothing on Escape", async () => {
    const s = setup({ pick: () => undefined });
    await showFlags(s.deps);
    expect(s.flagsList).not.toHaveBeenCalled();
    expect(s.opened).toHaveLength(0);
  });
  it("says not connected and calls nothing when disconnected", async () => {
    const s = setup({ connected: false });
    await showFlags(s.deps);
    expect(s.shown[0]).toMatch(/not connected/i);
    expect(s.labels).toHaveLength(0);
  });
});
describe("showFlags: what goes wrong", () => {
  it("says not connected when the connection went away behind the picker", async () => {
    const s = setup({});
    s.deps.window.showQuickPick = async (items) => {
      s.deps.client = () => undefined;
      return items[0];
    };
    await showFlags(s.deps);
    expect(s.flagsList).not.toHaveBeenCalled();
    expect(s.shown).toEqual(["Nimbus: not connected to the Gateway."]);
  });

  it.each([
    [-32602, "Nimbus: the Gateway has no feature flags for that service."],
    [-32000, "Nimbus: couldn't list feature flags: raw"],
  ])("All flags failing with %d says so and opens no tab", async (code, message) => {
    const s = setup({
      list: async () => {
        throw Object.assign(new Error("raw"), { code });
      },
    });
    await showFlags(s.deps);
    expect(s.shown).toEqual([message]);
    expect(s.opened).toEqual([]);
  });
});
