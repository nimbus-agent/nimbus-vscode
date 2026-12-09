import { describe, expect, test } from "vitest";
import type { SignalDeps } from "../../src/context/signals.js";
import { gitSection, problemsSection, SIGNAL_CATALOG } from "../../src/context/signals.js";
import { buildSnapshot } from "../../src/context/snapshot.js";

const editor = {
  path: "src/a.ts",
  scheme: "file",
  languageId: "typescript",
  line: 0,
  selection: "",
  isDirty: false,
};

const noDeps: SignalDeps = {
  client: () => undefined,
  now: () => 0,
  searchLimit: () => 20,
  connectorHealth: () => ({ count: 0, names: [] }),
};

describe("problemsSection", () => {
  test("lists errors and warnings, lowest line first, one-based for the reader", () => {
    const snap = buildSnapshot({
      generation: 1,
      editor,
      diagnostics: [
        { message: "second", severity: 1, line: 9, character: 0 },
        { message: "first", severity: 0, line: 2, character: 0 },
      ],
    });
    const section = problemsSection(snap, noDeps);
    expect(section.rows.map((r) => r.label)).toEqual(["Line 3: first", "Line 10: second"]);
  });

  test("drops Information and Hint, exactly as the lightbulb actions do", () => {
    const snap = buildSnapshot({
      generation: 2,
      editor,
      diagnostics: [
        { message: "fyi", severity: 2, line: 1, character: 0 },
        { message: "hint", severity: 3, line: 2, character: 0 },
      ],
    });
    expect(problemsSection(snap, noDeps).rows).toEqual([]);
    expect(problemsSection(snap, noDeps).empty).toBe("No errors or warnings in this file.");
  });

  test("says so when there is no file at all", () => {
    expect(problemsSection(buildSnapshot({ generation: 3 }), noDeps).empty).toBe("No file open.");
  });
});

describe("gitSection", () => {
  test("shows the branch and the changed-file count", () => {
    const snap = buildSnapshot({
      generation: 4,
      editor,
      git: { branch: "feat/x", changedPaths: ["src/a.ts", "src/b.ts"], repoRoot: "/w" },
    });
    expect(gitSection(snap, noDeps).rows.map((r) => r.label)).toEqual([
      "feat/x",
      "2 uncommitted files",
    ]);
  });

  test("uses the singular for one uncommitted file", () => {
    const snap = buildSnapshot({
      generation: 5,
      editor,
      git: { branch: "main", changedPaths: ["src/a.ts"], repoRoot: "/w" },
    });
    expect(gitSection(snap, noDeps).rows[1]?.label).toBe("1 uncommitted file");
  });

  test("omits the count row entirely when no one looked at the changed files", () => {
    const snap = buildSnapshot({
      generation: 41,
      editor,
      git: { branch: "main", changedPaths: undefined, repoRoot: "/w" },
    });
    const rows = gitSection(snap, noDeps).rows;
    expect(rows.map((r) => r.label)).toEqual(["main"]);
    expect(rows.some((r) => r.label.includes("uncommitted"))).toBe(false);
  });

  test("reports a detached HEAD rather than pretending there is a branch", () => {
    const snap = buildSnapshot({
      generation: 6,
      editor,
      git: { branch: undefined, changedPaths: [], repoRoot: "/w" },
    });
    expect(gitSection(snap, noDeps).rows[0]?.label).toBe("Detached HEAD");
  });

  test("says so when there is no repository", () => {
    expect(gitSection(buildSnapshot({ generation: 7, editor }), noDeps).empty).toBe(
      "No git repository here.",
    );
  });

  // The union and Set-dedupe happen in gitSummaryFor (real-context-view.ts),
  // untested vscode/git-extension glue by repo convention — gitSection only
  // ever sees an already-deduped list, so this case checks the plural render.
  test("renders a plural count for a multi-entry changed-path list", () => {
    const section = gitSection(
      buildSnapshot({
        generation: 1,
        git: { branch: "main", changedPaths: ["src/a.ts", "src/b.ts"], repoRoot: "/w" },
      }),
      noDeps,
    );
    expect(section.rows[1]?.label).toBe("2 uncommitted files");
  });

  test("omits the count row entirely when nothing has changed", () => {
    const section = gitSection(
      buildSnapshot({ generation: 2, git: { branch: "main", changedPaths: [], repoRoot: "/w" } }),
      noDeps,
    );
    expect(section.rows.map((r) => r.label)).toEqual(["main"]);
  });
});

describe("SIGNAL_CATALOG", () => {
  test("covers five signals: three local, two Gateway-backed", () => {
    expect(SIGNAL_CATALOG.map((s) => s.id)).toEqual([
      "problems",
      "git",
      "blame",
      "related",
      "connectors",
    ]);
    expect(
      SIGNAL_CATALOG.filter(
        (s) => s.id === "problems" || s.id === "git" || s.id === "connectors",
      ).every((s) => s.needsGateway === false),
    ).toBe(true);
    expect(
      SIGNAL_CATALOG.filter((s) => s.id === "blame" || s.id === "related").every(
        (s) => s.needsGateway === true,
      ),
    ).toBe(true);
  });

  test("each entry collects the section its id names", async () => {
    const snap = buildSnapshot({ generation: 8, editor });
    for (const spec of SIGNAL_CATALOG) {
      const section = await spec.collect(snap, noDeps);
      expect(section.id).toBe(spec.id);
    }
  });

  test("local signals declare no cache key; blame caches by line; related caches by query", () => {
    const snap = buildSnapshot({ generation: 9, editor });
    const problems = SIGNAL_CATALOG.find((s) => s.id === "problems");
    const git = SIGNAL_CATALOG.find((s) => s.id === "git");
    const blame = SIGNAL_CATALOG.find((s) => s.id === "blame");
    const related = SIGNAL_CATALOG.find((s) => s.id === "related");
    expect(problems?.cacheKey(snap)).toBeUndefined();
    expect(git?.cacheKey(snap)).toBeUndefined();
    expect(blame?.cacheKey(snap)).toBe("src/a.ts:0");
    expect(related?.cacheKey(snap)).toBe("src/a.ts:");
  });

  test("related's cache key includes the path, so two files sharing a selection do not collide", () => {
    const related = SIGNAL_CATALOG.find((s) => s.id === "related");
    const a = buildSnapshot({
      generation: 10,
      editor: { ...editor, selection: "parseWidget" },
    });
    const b = buildSnapshot({
      generation: 11,
      editor: { ...editor, path: "src/b.ts", selection: "parseWidget" },
    });
    expect(related?.cacheKey(a)).not.toBe(related?.cacheKey(b));
  });
});

describe("rows carry the command they open", () => {
  const snap = buildSnapshot({
    generation: 90,
    editor,
    git: { branch: "feat/x", changedPaths: ["src/a.ts"], repoRoot: "/w" },
    diagnostics: [{ message: "boom", severity: 0, line: 4, character: 2 }],
  });

  test("a problem row goes to that diagnostic in this file", () => {
    expect(problemsSection(snap, noDeps).rows[0]?.command).toEqual({
      id: "nimbus.context.goToProblem",
      args: [{ ref: "src/a.ts", line: 4, character: 2 }],
    });
  });

  test("the branch row opens Your branch, with no arguments", () => {
    expect(gitSection(snap, noDeps).rows[0]?.command).toEqual({ id: "nimbus.branchView.focus" });
  });

  test("a detached HEAD opens Your branch too, which explains itself", () => {
    const detached = buildSnapshot({
      generation: 91,
      editor,
      git: { branch: undefined, changedPaths: [], repoRoot: "/w" },
    });
    expect(gitSection(detached, noDeps).rows[0]?.command).toEqual({
      id: "nimbus.branchView.focus",
    });
  });

  test("the uncommitted row reviews this repository's changes", () => {
    expect(gitSection(snap, noDeps).rows[1]?.command).toEqual({
      id: "nimbus.context.reviewChanges",
    });
  });
});
