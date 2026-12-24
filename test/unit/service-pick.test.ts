import type { ServiceView } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { pickServiceName } from "../../src/service-pick.js";

const svc = (id: string): ServiceView => ({ id }) as ServiceView;

const OPTIONS = {
  placeHolder: "Which service?",
  prompt: "Service name",
  validate: (): string | undefined => undefined,
  maxLabel: 60,
};

type Row = { label: string; service?: string; alwaysShow?: boolean };

function setup(o: {
  catalog?: { repo: ServiceView[]; all: ServiceView[] };
  pick?: string;
  input?: string;
}) {
  const shown: Row[][] = [];
  let inputs = 0;
  const deps = {
    services: async () => o.catalog,
    pick: (async (items: readonly Row[]) => {
      shown.push([...items]);
      return items.find((i) => i.label === o.pick);
    }) as never,
    input: (async () => {
      inputs += 1;
      return o.input;
    }) as never,
  };
  return { deps, shown, inputs: () => inputs };
}

describe("pickServiceName", () => {
  it("keeps the Type a name… row in the list whatever is typed into the filter", async () => {
    const s = setup({ catalog: { repo: [svc("pay")], all: [svc("ledger")] }, pick: "ledger" });
    expect(await pickServiceName(s.deps, OPTIONS)).toBe("ledger");
    expect(s.shown[0]?.map((r) => [r.label, r.alwaysShow === true])).toEqual([
      ["pay", false],
      ["ledger", false],
      ["Type a name…", true],
    ]);
    expect(s.inputs()).toBe(0);
  });

  it("asks for the name straight away when there is no service to list", async () => {
    for (const catalog of [undefined, { repo: [], all: [] }]) {
      const s = setup({ ...(catalog === undefined ? {} : { catalog }), input: "  checkout " });
      expect(await pickServiceName(s.deps, OPTIONS)).toBe("checkout");
      expect(s.shown).toEqual([]);
      expect(s.inputs()).toBe(1);
    }
  });

  it("a catalog whose services are all unlistable is also no list", async () => {
    const s = setup({ catalog: { repo: [svc("hidden")], all: [] }, input: "pay" });
    expect(await pickServiceName(s.deps, { ...OPTIONS, listable: () => false })).toBe("pay");
    expect(s.shown).toEqual([]);
  });

  it("escape at the list, or at the name box, picks nothing", async () => {
    const atList = setup({ catalog: { repo: [svc("pay")], all: [] } });
    expect(await pickServiceName(atList.deps, OPTIONS)).toBeUndefined();
    expect(atList.inputs()).toBe(0);
    const atBox = setup({});
    expect(await pickServiceName(atBox.deps, OPTIONS)).toBeUndefined();
  });
});
