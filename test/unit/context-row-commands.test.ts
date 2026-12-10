import { describe, expect, test } from "vitest";

import { offersFor } from "../../src/context/offers.js";
import {
  parseProblemTarget,
  ROW_COMMAND_IDS,
  validateInbound,
} from "../../src/context/protocol.js";
import { SIGNAL_CATALOG, type SignalDeps, type SignalRow } from "../../src/context/signals.js";
import { buildSnapshot } from "../../src/context/snapshot.js";

// The drift guard. A row the panel renders as clickable posts its command back
// through the webview, where validateInbound decides whether it runs. A row
// whose command is not allowlisted, or whose arguments that command refuses,
// would render as a button that logs a warning and does nothing — so every
// command any collector emits must pass the same check the webview's message
// will meet.

const snapshot = buildSnapshot({
  generation: 1,
  editor: {
    path: "src/a.ts",
    repoPath: "src/a.ts",
    scheme: "file",
    languageId: "typescript",
    line: 4,
    selection: "",
    isDirty: false,
  },
  git: { branch: "feat/x", changedPaths: ["src/a.ts"], repoRoot: "/w" },
  diagnostics: [
    { message: "an error", severity: 0, line: 4, character: 2 },
    { message: "a warning", severity: 1, line: 9, character: 0 },
  ],
});

const deps: SignalDeps = {
  client: () => ({
    agentsWhyPeek: async () => ({ found: false }) as never,
    searchRanked: async () => [],
  }),
  now: () => 0,
  searchLimit: () => 5,
  connectorHealth: () => ({ count: 1, names: ["github"] }),
  branch: () => ({ repoRoot: "/w", branch: "feat/x", pr: { number: 7 }, ci: "failure" }),
};

async function allRows(): Promise<Map<string, readonly SignalRow[]>> {
  const out = new Map<string, readonly SignalRow[]>();
  for (const spec of SIGNAL_CATALOG) {
    out.set(spec.id, (await spec.collect(snapshot, deps)).rows);
  }
  return out;
}

describe("every clickable row's command passes the webview boundary", () => {
  test("the fixture lights up every actionable row, so the guard cannot pass vacuously", async () => {
    const rows = await allRows();
    expect(rows.get("problems")?.map((r) => r.label)).toEqual([
      "Line 5: an error",
      "Line 10: a warning",
    ]);
    expect(rows.get("git")?.map((r) => r.label)).toEqual([
      "feat/x",
      "1 uncommitted file",
      "PR #7 · CI ✗",
    ]);
    expect(rows.get("connectors")?.map((r) => r.label)).toEqual(["github"]);
  });

  test("each actionable row runs a known row command with arguments it accepts", async () => {
    const actions = [...(await allRows()).values()]
      .flat()
      .flatMap((r) => (r.action === undefined ? [] : [r.action]));
    expect(actions.length).toBeGreaterThanOrEqual(6);
    const known: readonly string[] = Object.values(ROW_COMMAND_IDS);
    expect(actions.filter((a) => a.kind === "connector")).toEqual([
      { kind: "connector", serviceId: "github" },
    ]);
    for (const a of actions) {
      if (a.kind !== "command") continue;
      expect(known, a.id).toContain(a.id);
      if (a.id === ROW_COMMAND_IDS.goToProblem) {
        expect(a.args).toHaveLength(1);
        expect(parseProblemTarget(a.args?.[0])).toBeDefined();
      } else {
        expect(a.args ?? []).toEqual([]);
      }
    }
  });
});

describe("every offer's command passes the webview boundary", () => {
  const detached = buildSnapshot({
    generation: 2,
    git: { branch: undefined, changedPaths: [], repoRoot: "/w" },
  });

  test.each([
    ["on a branch", snapshot],
    ["on a detached HEAD", detached],
  ])("%s", (_name, snap) => {
    const offers = offersFor(snap);
    const preflight = offers.find((o) => o.briefId === "preflight");
    expect(preflight).toBeDefined();
    for (const o of offers) {
      const result = validateInbound({ type: "run", command: o.command, args: o.args ?? [] });
      expect(result, `${o.command} ${JSON.stringify(o.args)}`).toMatchObject({ kind: "run" });
    }
  });

  test("the branch fixture really does pre-fill Safe to deploy?", () => {
    expect(offersFor(snapshot).find((o) => o.briefId === "preflight")?.args).toEqual([
      { ref: "feat/x" },
    ]);
  });
});
