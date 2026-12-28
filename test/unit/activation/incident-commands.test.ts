import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const reached = vi.hoisted(() => [] as string[]);
const openFileAt = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../../src/incidents/commands.js", () => ({
  createIncidentCommands: () =>
    new Proxy(
      {},
      {
        get:
          (_t, name) =>
          (...args: unknown[]) => {
            reached.push(`${String(name)}(${args.join(", ")})`);
          },
      },
    ),
}));
vi.mock("../../../src/context/real-context-view.js", () => ({ openFileAt }));

import { registerIncidentCommands } from "../../../src/activation/incident-commands.js";
import { createUnsupportedLatch } from "../../../src/rpc-errors.js";
import { fakeCore } from "./helpers.js";

beforeEach(() => vi.clearAllMocks());

function setup(client?: unknown, commandUi: unknown = {}) {
  const f = fakeCore({ client });
  registerIncidentCommands({
    core: f.core,
    commandUi: commandUi as never,
    latch: createUnsupportedLatch(),
    incidents: {} as never,
    versionGate: {} as never,
    egressGate: {} as never,
    runWithProgress: vi.fn() as never,
    firstDeclaredService: () => undefined,
  });
  return f;
}

test("each incident command reaches its own action, with the row it was run on", async () => {
  const f = setup();
  const ids = [
    "nimbus.showIncidentRecord",
    "nimbus.showIncidentTimeline",
    "nimbus.showIncidentFindings",
    "nimbus.showIncidentTimelineVersion",
    "nimbus.showIncidentFindingsAll",
    "nimbus.showIncidentCascade",
    "nimbus.refreshIncidents",
  ];
  for (const id of ids) await f.run(id, "row");
  expect(reached).toEqual([
    "showRecord(row)",
    "showTimeline(row)",
    "showFindings(row)",
    "showTimelineVersion(row)",
    "showFindingsAll(row)",
    "showCascade()",
    "refresh()",
  ]);
});

describe("incident debt on this machine's disk", () => {
  let root = "";
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "nimbus-debt-"));
    await writeFile(join(root, "refunds.ts"), "export function refund() {}\n");
    await mkdir(join(root, "ledger.ts"));
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  const symbol = (name: string, file: string) => ({
    name,
    file,
    root,
    incidentCount: 2,
    lastTouchMs: null,
    incidents: [],
  });
  const result = () => ({
    status: "ok",
    windowDays: 365,
    untouchedDays: 180,
    minIncidents: 2,
    symbols: [
      symbol("refund", "refunds.ts"),
      symbol("gone", "deleted.ts"),
      symbol("ledger", "ledger.ts"),
    ],
    omitted: 0,
    gaps: [],
    counts: { incidentsScanned: 3, rootsScanned: 1, filesJudged: 9 },
  });

  /** Runs *Show Incident Debt*, then *Go to Symbol*, and returns the rows that were offered. */
  async function goTo(folderScheme?: string) {
    const rows: string[][] = [];
    const info = vi.fn(async (): Promise<string | undefined> => undefined);
    const f = setup(
      { incidentDebt: async () => result() },
      {
        pick: async (items: ReadonlyArray<{ label: string }>) => {
          rows.push(items.map((i) => i.label));
          return items[0];
        },
        withProgress: (_title: string, body: () => Promise<unknown>) => body(),
        open: async () => undefined,
        info,
        warn: vi.fn(),
        error: vi.fn(),
        now: () => 0,
        log: { info: vi.fn(), warn: vi.fn() },
      },
    );
    const uri =
      folderScheme === undefined ? { fsPath: root } : { fsPath: root, scheme: folderScheme };
    (f.workspace as { workspaceFolders: unknown }).workspaceFolders = [{ uri }];
    await f.run("nimbus.showIncidentDebt");
    rows.length = 0;
    await f.run("nimbus.goToDebtSymbol");
    return { rows, info };
  }

  test("offers only a file that is there, and opens it at the symbol", async () => {
    const { rows } = await goTo();
    expect(rows).toEqual([["refund"]]);
    expect(openFileAt).toHaveBeenCalledWith(
      expect.stringMatching(/refunds\.ts$/),
      undefined,
      "refund",
    );
  });

  test("a workspace folder that is not on this machine's disk opens nothing", async () => {
    const { rows, info } = await goTo("vscode-vfs");
    expect(rows).toEqual([]);
    expect(info).toHaveBeenCalledWith(expect.stringContaining("can be opened in this window"));
    expect(openFileAt).not.toHaveBeenCalled();
  });
});
