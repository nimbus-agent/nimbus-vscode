import { beforeEach, describe, expect, test, vi } from "vitest";

const showFlags = vi.hoisted(() => vi.fn(async () => undefined));
const oncall = vi.hoisted(() => ({
  showNow: vi.fn(),
  showNowFor: vi.fn(),
  showHandoff: vi.fn(),
  showHandoffFor: vi.fn(),
}));
const createOncallCommands = vi.hoisted(() => vi.fn(() => oncall));
const cost = vi.hoisted(() => ({ showCostFor: vi.fn() }));
const createCostCommands = vi.hoisted(() => vi.fn(() => cost));
vi.mock("../../../src/flags/commands.js", () => ({ showFlags }));
vi.mock("../../../src/oncall/commands.js", () => ({ createOncallCommands }));
vi.mock("../../../src/cost/commands.js", () => ({ createCostCommands }));

import {
  registerHandoffCommands,
  registerServiceCommands,
} from "../../../src/activation/service-commands.js";
import { captured, fakeCore } from "./helpers.js";

interface Seed {
  file?: string;
  forge?: unknown;
  catalog?: unknown;
  row?: { service?: string | null };
}

function setup(seed: Seed = {}) {
  const f = fakeCore({ client: {} });
  const oncallChip = { readNow: vi.fn() };
  const get = vi.fn();
  const service = registerServiceCommands({
    core: f.core,
    commandUi: {} as never,
    openReadonlyJson: vi.fn(),
    caches: {
      latch: {},
      catalog: { peek: () => seed.catalog },
      oncallService: { get },
      cost: { get },
    } as never,
    branch: { activeFile: () => seed.file, repositories: () => [] } as never,
    forge: { forgeInRepos: () => seed.forge } as never,
    servicePickCatalog: {} as never,
    oncallChip: oncallChip as never,
    incidentRow: () => seed.row,
  });
  registerHandoffCommands(f.core, service);
  return { ...f, service, oncallChip, get };
}

const forge = { service: "github", repo: "acme/api", host: "github.com" };

beforeEach(() => vi.clearAllMocks());

describe("service commands", () => {
  test("each command reaches its feature", async () => {
    const f = setup();
    await f.run("nimbus.showOncallNow");
    await f.run("nimbus.showCostFor", "svc");
    await f.run("nimbus.showOncallHandoff");
    await f.run("nimbus.showOncallHandoffFor");
    expect(oncall.showNow).toHaveBeenCalledTimes(1);
    expect(cost.showCostFor).toHaveBeenCalledWith("svc");
    expect(oncall.showHandoff).toHaveBeenCalledTimes(1);
    expect(oncall.showHandoffFor).toHaveBeenCalledTimes(1);
  });

  test("an incident row's service comes from the view, never from the payload", async () => {
    await setup({ row: { service: "payments" } }).run("nimbus.showOncallNowFor", { id: 1 });
    expect(oncall.showNowFor).toHaveBeenLastCalledWith({ service: "payments" });
    await setup({ row: { service: null } }).run("nimbus.showOncallNowFor", { id: 2 });
    expect(oncall.showNowFor).toHaveBeenLastCalledWith({ id: 2 });
    await setup().run("nimbus.showOncallNowFor", { id: 3 });
    expect(oncall.showNowFor).toHaveBeenLastCalledWith({ id: 3 });
  });

  test("there is no declared service without a file, a forge or a cached catalog", () => {
    expect(setup().service.firstDeclaredService()).toBeUndefined();
    expect(setup({ file: "/a.ts" }).service.firstDeclaredService()).toBeUndefined();
    expect(setup({ file: "/a.ts", forge }).service.firstDeclaredService()).toBeUndefined();
    expect(
      setup({ file: "/a.ts", forge, catalog: { services: [] } }).service.firstDeclaredService(),
    ).toBeUndefined();
  });

  test("the first declared service of the active file's repository wins", () => {
    const listed = (id: string, declared: boolean) => ({
      id,
      declared,
      repos: ["github:acme/api"],
    });
    const catalog = { services: [listed("adhoc", false), listed("payments", true)] };
    expect(setup({ file: "/a.ts", forge, catalog }).service.firstDeclaredService()).toBe(
      "payments",
    );
  });

  test("the pickers and caches are read through the adapters", async () => {
    const f = setup();
    await f.run("nimbus.showFlags");
    const flags = captured(showFlags) as unknown as {
      client(): unknown;
      window: Record<string, (...args: unknown[]) => unknown>;
    };
    expect(flags.client()).toBeDefined();
    flags.window["showQuickPick"]?.([], {});
    flags.window["showErrorMessage"]?.("e");
    flags.window["showInformationMessage"]?.("i");
    expect(f.window.showErrorMessage).toHaveBeenCalledWith("e");
    expect(f.window.showInformationMessage).toHaveBeenCalledWith("i", {});

    const onCallDeps = captured(createOncallCommands);
    onCallDeps["readNow"]?.();
    onCallDeps["readNowFor"]?.("svc", { fresh: true });
    captured(createCostCommands)["read"]?.("target", "14d", {});
    expect(f.oncallChip.readNow).toHaveBeenCalledTimes(1);
    expect(f.get.mock.calls).toEqual([
      ["svc", { fresh: true }],
      ["target", "14d", {}],
    ]);
  });
});

describe("package history's starting name", () => {
  const manifest = ["{", '  "dependencies": {', '    "left-pad": "^1.3.0"', "  }", "}"];
  const editor = (selected: string) => ({
    selection: { isEmpty: selected === "", active: { line: 2 } },
    document: {
      fileName: "/repo/package.json",
      getText: () => selected,
      lineAt: (line: number) => ({ text: manifest[line] ?? "" }),
    },
  });

  async function offered(activeTextEditor: unknown): Promise<string | undefined> {
    let value: string | undefined;
    const f = fakeCore({ client: {} });
    f.window.activeTextEditor = activeTextEditor;
    registerServiceCommands({
      core: f.core,
      commandUi: {
        input: async (opts: { value: string }) => {
          value = opts.value;
          return undefined;
        },
      } as never,
      openReadonlyJson: vi.fn(),
      caches: { latch: { get: () => undefined } } as never,
      branch: {} as never,
      forge: {} as never,
      servicePickCatalog: {} as never,
      oncallChip: {} as never,
      incidentRow: () => undefined,
    });
    await f.run("nimbus.showPackageHistory");
    return value;
  }

  test("is the selection, else the dependency on the cursor's line, else nothing", async () => {
    expect(await offered(editor("@scope/pkg"))).toBe("@scope/pkg");
    expect(await offered(editor(""))).toBe("left-pad");
    expect(await offered(undefined)).toBe("");
  });
});
