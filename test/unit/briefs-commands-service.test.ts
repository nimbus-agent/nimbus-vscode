// The per-service briefs, their service pick, and the glossary.

import { describe, expect, test } from "vitest";
import { type BriefCommandDeps, createBriefCommands } from "../../src/briefs/commands.js";
import { harness, svc } from "./helpers/briefs-commands-harness.js";

describe("brief commands", () => {
  test("decisions with an arg sends that service and shows no picker", async () => {
    const h = harness();
    await createBriefCommands(h.deps).decisions({ service: "pay" });
    expect(h.picks).toEqual([]);
    expect(h.calls[0]?.brief).toBe("decisions");
    expect(h.calls[0]?.params).toEqual({ service: "pay" });
    expect(h.calls[0]?.meta).toEqual({
      action: "Decisions here (agents.decisions)",
      files: [],
      inputs: ["service: pay"],
      omissions: [],
    });
    expect(h.opened[0]?.title).toBe("Nimbus — Decisions here.md");
  });

  test("changelog lists the repo's services first, then the rest without duplicates, then All services", async () => {
    const h = harness();
    h.pickLabel = "ledger";
    await createBriefCommands(h.deps).changelog();
    expect(h.picks).toEqual([["pay", "ledger", "auth", "All services"]]);
    expect(h.calls[0]?.brief).toBe("changelog");
    expect(h.calls[0]?.params).toEqual({ service: "ledger" });
  });

  test("picking All services sends {} and the manifest says service: all", async () => {
    const h = harness();
    h.pickLabel = "All services";
    await createBriefCommands(h.deps).decisions();
    expect(h.calls[0]?.params).toEqual({});
    expect(h.calls[0]?.meta).toEqual({
      action: "Decisions here (agents.decisions)",
      files: [],
      inputs: ["service: all"],
      omissions: [],
    });
  });

  test("Escape at the service picker sends nothing", async () => {
    const h = harness();
    await createBriefCommands(h.deps).changelog();
    expect(h.calls).toEqual([]);
    expect(h.opened).toEqual([]);
  });

  test("never offers a catalog id the Gateway would refuse", async () => {
    const h = harness({
      services: async () => ({
        repo: [svc(""), svc("pay")],
        all: [svc("x".repeat(65)), svc("bad\u0007id"), svc("ok\nline"), svc("x".repeat(64))],
      }),
    });
    await createBriefCommands(h.deps).decisions();
    expect(h.picks).toEqual([["pay", "x".repeat(64), "All services"]]);
  });

  test("without a catalog the picker still offers All services alone", async () => {
    const h = harness({ services: async () => undefined });
    h.pickLabel = "All services";
    await createBriefCommands(h.deps).decisions();
    expect(h.picks).toEqual([["All services"]]);
    expect(h.calls[0]?.params).toEqual({});
  });

  test("a service brief needs no editor", async () => {
    const h = harness({ activeEditor: () => undefined });
    await createBriefCommands(h.deps).changelog({ service: "pay" });
    expect(h.calls[0]?.params).toEqual({ service: "pay" });
  });

  describe("glossary", () => {
    const withSelection = (text: string): Partial<BriefCommandDeps> => ({
      activeEditor: () => ({
        document: {
          getText: () => text,
          fileName: "/home/dev/proj/src/a.ts",
          languageId: "ts",
          uri: { scheme: "file" },
          lineAt: () => ({ text: "" }),
        },
        selection: {
          isEmpty: false,
          active: { line: 1, character: 0 },
          start: { line: 0, character: 0 },
          end: { line: 1, character: 0 },
        },
      }),
    });

    test("an arg sends that term with no prompt", async () => {
      const h = harness();
      await createBriefCommands(h.deps).glossary({ term: "ledger" });
      expect(h.prompts).toEqual([]);
      expect(h.calls[0]?.brief).toBe("glossary");
      expect(h.calls[0]?.params).toEqual({ term: "ledger" });
      expect(h.calls[0]?.meta).toEqual({
        action: "What does this mean? (agents.glossary)",
        files: [],
        inputs: ["term: ledger"],
        omissions: [],
      });
    });

    test("a single-line selection is trimmed and sent without a prompt", async () => {
      const h = harness(withSelection("  ledger  "));
      await createBriefCommands(h.deps).glossary();
      expect(h.prompts).toEqual([]);
      expect(h.calls[0]?.params).toEqual({ term: "ledger" });
    });

    test("a two-line selection opens the input box prefilled with the word at the cursor", async () => {
      const h = harness(withSelection("a\nb"), undefined, ["idem"]);
      await createBriefCommands(h.deps).glossary();
      expect(h.prefills).toEqual(["cursorword"]);
      expect(h.calls[0]?.params).toEqual({ term: "idem" });
    });

    test("the input box rejects a term the Gateway-side rule would refuse", async () => {
      const h = harness({}, undefined, [undefined]);
      await createBriefCommands(h.deps).glossary();
      const validate = h.validators[0];
      expect(validate?.("x".repeat(65))).toBeDefined();
      expect(validate?.("ok term")).toBeUndefined();
      expect(validate?.("")).toBeUndefined();
    });

    test("an empty submit sends {} and the manifest says the whole glossary", async () => {
      const h = harness({}, undefined, [""]);
      await createBriefCommands(h.deps).glossary();
      expect(h.calls[0]?.params).toEqual({});
      expect(h.calls[0]?.meta).toEqual({
        action: "What does this mean? (agents.glossary)",
        files: [],
        inputs: ["term: (whole glossary)"],
        omissions: [],
      });
    });

    test("Escape sends nothing", async () => {
      const h = harness({}, undefined, [undefined]);
      await createBriefCommands(h.deps).glossary();
      expect(h.calls).toEqual([]);
      expect(h.opened).toEqual([]);
    });

    test("with no editor the input box has no prefill", async () => {
      const h = harness(
        { activeEditor: () => undefined, wordAtCursor: () => undefined },
        undefined,
        ["x"],
      );
      await createBriefCommands(h.deps).glossary();
      expect(h.prefills).toEqual([undefined]);
      expect(h.calls[0]?.params).toEqual({ term: "x" });
    });
  });
});
