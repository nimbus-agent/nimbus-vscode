import { describe, expect, test } from "vitest";

import { BRIEF_CATALOG } from "../../src/briefs/catalog.js";
import { offersFor } from "../../src/context/offers.js";
import { buildSnapshot } from "../../src/context/snapshot.js";

const withFile = buildSnapshot({
  generation: 1,
  editor: {
    path: "src/a.ts",
    scheme: "file",
    languageId: "typescript",
    line: 41,
    selection: "",
    isDirty: false,
  },
});
const withoutFile = buildSnapshot({ generation: 2 });

// Contexts the panel never offers: an incident, you, or a service scope.
const NEVER_OFFERED = new Set<string>(["incident", "self", "serviceScope"]);

describe("offersFor", () => {
  test("offers every brief when a file and a cursor line are known", () => {
    expect(offersFor(withFile)).toHaveLength(
      BRIEF_CATALOG.filter((b) => !NEVER_OFFERED.has(b.context)).length,
    );
  });

  test("pre-fills the editor target for the briefs that take one", () => {
    const why = offersFor(withFile).find((o) => o.briefId === "why");
    expect(why?.args).toEqual([{ ref: "src/a.ts", line: 41 }]);
    expect(why?.command).toBe("nimbus.brief.why");
  });

  test("omits the editor-backed briefs when there is no file", () => {
    const ids = offersFor(withoutFile).map((o) => o.briefId);
    expect(ids).toEqual(["decisions", "glossary", "changelog", "huddle", "janitor", "preflight"]);
  });

  test("leaves the prompted briefs without arguments — they ask for their own input", () => {
    const janitor = offersFor(withFile).find((o) => o.briefId === "janitor");
    expect(janitor !== undefined && "args" in janitor).toBe(false);
  });

  // The other half of protocol.ts's derived allowlist: a target is attached for
  // exactly the briefs that take an EditorTarget, so the panel never posts an argument
  // the host validator refuses.
  test("attaches a target for exactly the briefs needsEditor names", () => {
    // withFile has no git summary, so preflight carries no prefill here.
    const withTarget = offersFor(withFile)
      .filter((o) => o.args !== undefined)
      .map((o) => o.command);
    expect(withTarget).toEqual(
      BRIEF_CATALOG.filter((s) => s.context === "file" || s.context === "fileAndLine").map(
        (s) => s.command,
      ),
    );
  });

  test("offers the service briefs bare, with or without a file", () => {
    for (const snapshot of [withFile, withoutFile]) {
      for (const id of ["decisions", "changelog"]) {
        const offer = offersFor(snapshot).find((o) => o.briefId === id);
        expect(offer?.command).toBe(`nimbus.brief.${id}`);
        expect(offer !== undefined && "args" in offer).toBe(false);
      }
    }
  });

  test("pre-fills the glossary term from a qualifying selection, else offers it bare", () => {
    const withSelection = (selection: string) =>
      buildSnapshot({
        generation: 3,
        editor: {
          path: "src/a.ts",
          scheme: "file",
          languageId: "typescript",
          line: 1,
          selection,
          isDirty: false,
        },
      });
    const glossary = (s: ReturnType<typeof withSelection>) =>
      offersFor(s).find((o) => o.briefId === "glossary");
    expect(glossary(withSelection("  ledger  "))?.args).toEqual([{ term: "ledger" }]);
    expect(glossary(withSelection("two\nlines"))?.args).toBeUndefined();
    expect(glossary(withSelection("x".repeat(65)))?.args).toBeUndefined();
    expect(glossary(withFile)?.command).toBe("nimbus.brief.glossary");
    expect(glossary(withFile)?.args).toBeUndefined();
    expect(glossary(withoutFile)?.command).toBe("nimbus.brief.glossary");
  });

  test("offers the ownership brief bare when a path is known, and not otherwise", () => {
    const offer = offersFor(withFile).find((o) => o.briefId === "ownership");
    expect(offer?.command).toBe("nimbus.brief.ownership");
    expect(offer !== undefined && "args" in offer).toBe(false);
    expect(offersFor(withoutFile).some((o) => o.briefId === "ownership")).toBe(false);
  });

  // An on-call brief on every file would be noise: the panel is about the code
  // being read, and the brief needs an incident, a service or an identity.
  test("never offers the on-call brief", () => {
    const withSelection = buildSnapshot({
      generation: 4,
      editor: {
        path: "src/a.ts",
        scheme: "file",
        languageId: "typescript",
        line: 1,
        selection: "ledger",
        isDirty: false,
      },
    });
    const withBranch = buildSnapshot({
      generation: 5,
      git: { branch: "feat/x", changedPaths: [], repoRoot: "/w" },
    });
    for (const s of [withFile, withSelection, withBranch, withoutFile])
      expect(offersFor(s).some((o) => o.briefId === "oncall")).toBe(false);
  });

  // Standup and the contribution record are about you, resolved by the Gateway;
  // excellence needs a scope and a window the panel cannot supply.
  test("never offers the team-day briefs", () => {
    const withSelection = buildSnapshot({
      generation: 6,
      editor: {
        path: "src/a.ts",
        scheme: "file",
        languageId: "typescript",
        line: 1,
        selection: "ledger",
        isDirty: false,
      },
    });
    const withBranch = buildSnapshot({
      generation: 7,
      git: { branch: "feat/x", changedPaths: [], repoRoot: "/w" },
    });
    for (const s of [withFile, withSelection, withBranch, withoutFile])
      for (const o of offersFor(s))
        expect(["standup", "negotiate", "excellence"]).not.toContain(o.briefId);
  });

  test("never invents a command outside the catalog", () => {
    const known = new Set(BRIEF_CATALOG.map((b) => b.command));
    for (const offer of offersFor(withFile)) expect(known.has(offer.command)).toBe(true);
  });

  test("preserves catalog order so the panel is stable between renders", () => {
    expect(offersFor(withFile).map((o) => o.briefId)).toEqual(
      BRIEF_CATALOG.filter((b) => !NEVER_OFFERED.has(b.context)).map((b) => b.id),
    );
  });
});

describe("Safe to deploy? is pre-filled with the current branch", () => {
  const onBranch = (branch: string | undefined) =>
    buildSnapshot({
      generation: 3,
      git: { branch, changedPaths: [], repoRoot: "/w" },
    });
  const preflight = (branch: string | undefined) =>
    offersFor(onBranch(branch)).find((o) => o.briefId === "preflight");

  test("carries the branch as its ref", () => {
    expect(preflight("feat/x")?.args).toEqual([{ ref: "feat/x" }]);
  });

  test.each([
    ["a detached HEAD", undefined],
    ["a branch name over 255 chars", "x".repeat(256)],
    ["a branch name with a newline", "a\nb"],
  ])("carries nothing on %s, so the prompt starts empty", (_name, branch) => {
    const offer = preflight(branch);
    expect(offer).toBeDefined();
    expect(offer !== undefined && "args" in offer).toBe(false);
  });
});
