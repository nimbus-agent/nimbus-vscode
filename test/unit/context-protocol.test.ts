import { describe, expect, test } from "vitest";

import { BRIEF_CATALOG } from "../../src/briefs/catalog.js";
import {
  allowedCommandIds,
  isValidRef,
  parsePreflightPrefill,
  parseProblemTarget,
  parseServiceArg,
  parseTermArg,
  ROW_COMMAND_IDS,
  validateInbound,
} from "../../src/context/protocol.js";

describe("allowedCommandIds", () => {
  test("covers every brief command the panel can offer", () => {
    expect(allowedCommandIds().has("nimbus.brief.why")).toBe(true);
    expect(allowedCommandIds().has("nimbus.brief.preflight")).toBe(true);
  });

  test("does not admit a command the panel never offers", () => {
    expect(allowedCommandIds().has("workbench.action.terminal.sendSequence")).toBe(false);
  });
});

describe("validateInbound", () => {
  test("accepts the ready handshake", () => {
    expect(validateInbound({ type: "ready" })).toEqual({ kind: "ready" });
  });

  test("accepts an allowlisted command with no arguments", () => {
    expect(validateInbound({ type: "run", command: "nimbus.brief.huddle" })).toEqual({
      kind: "run",
      command: "nimbus.brief.huddle",
      args: [],
    });
  });

  test("accepts an allowlisted command with a well-formed editor target", () => {
    const msg = { type: "run", command: "nimbus.brief.why", args: [{ ref: "src/a.ts", line: 4 }] };
    expect(validateInbound(msg)).toEqual({
      kind: "run",
      command: "nimbus.brief.why",
      args: [{ ref: "src/a.ts", line: 4 }],
    });
  });

  test("rejects a command outside the allowlist", () => {
    const result = validateInbound({ type: "run", command: "workbench.action.reloadWindow" });
    expect(result.kind).toBe("rejected");
  });

  test("rejects an allowlisted command whose argument is malformed", () => {
    const result = validateInbound({
      type: "run",
      command: "nimbus.brief.why",
      args: [{ ref: "src/a.ts", line: "four" }],
    });
    expect(result.kind).toBe("rejected");
  });

  test("rejects more arguments than the command takes", () => {
    const result = validateInbound({
      type: "run",
      command: "nimbus.brief.why",
      args: [
        { ref: "a", line: 1 },
        { ref: "b", line: 2 },
      ],
    });
    expect(result.kind).toBe("rejected");
  });

  test("rejects args that are not an array at all", () => {
    const result = validateInbound({ type: "run", command: "nimbus.brief.why", args: "boom" });
    expect(result.kind).toBe("rejected");
    expect(result.kind === "rejected" && result.reason).toBe("args is not an array");
  });

  test("rejects an argument handed to a command that takes none", () => {
    const result = validateInbound({
      type: "run",
      command: "nimbus.brief.huddle",
      args: [{ ref: "src/a.ts", line: 4 }],
    });
    expect(result.kind).toBe("rejected");
  });

  test("rejects anything that is not a known message shape", () => {
    expect(validateInbound(null).kind).toBe("rejected");
    expect(validateInbound("run").kind).toBe("rejected");
    expect(validateInbound({ type: "explode" }).kind).toBe("rejected");
  });

  test("rejects a run message whose command is missing or not a string, saying so", () => {
    expect(validateInbound({ type: "run", command: 42 })).toEqual({
      kind: "rejected",
      reason: "command is not a string",
    });
    expect(validateInbound({ type: "run" })).toEqual({
      kind: "rejected",
      reason: "command is not a string",
    });
  });

  test("rejects a bare string where an editor target object belongs", () => {
    // A "ref:line" string is the obvious wrong shape for a webview to send; it
    // must not slip through as if it were { ref, line }.
    expect(
      validateInbound({ type: "run", command: "nimbus.brief.why", args: ["src/a.ts:4"] }),
    ).toEqual({ kind: "rejected", reason: "nimbus.brief.why needs { ref: string, line: number }" });
    expect(validateInbound({ type: "run", command: "nimbus.brief.why", args: [null] })).toEqual({
      kind: "rejected",
      reason: "nimbus.brief.why needs { ref: string, line: number }",
    });
  });
});

// The set of commands that may carry an EditorTarget is derived from the catalog
// through needsEditor rather than hand-written, so the panel can never render a
// pre-filled button whose message this validator then refuses. A seventh brief
// with `context: "file"` used to be exactly that trap; this pins it shut.
const takesTarget = (spec: { context: string }): boolean =>
  spec.context === "file" || spec.context === "fileAndLine";

describe("which commands may carry an editor target", () => {
  const target = { ref: "src/a.ts", line: 4 };

  test("accepts one exactly for the catalog commands whose context is file or fileAndLine", () => {
    const accepts = BRIEF_CATALOG.filter(
      (spec) =>
        validateInbound({ type: "run", command: spec.command, args: [target] }).kind === "run",
    ).map((spec) => spec.command);
    expect(accepts).toEqual(BRIEF_CATALOG.filter(takesTarget).map((s) => s.command));
  });

  test("ownership runs bare and refuses an editor target", () => {
    expect(validateInbound({ type: "run", command: "nimbus.brief.ownership" })).toEqual({
      kind: "run",
      command: "nimbus.brief.ownership",
      args: [],
    });
    expect(
      validateInbound({ type: "run", command: "nimbus.brief.ownership", args: [target] }).kind,
    ).toBe("rejected");
  });

  test("decisions and changelog run bare or with a plain { service }, and refuse the rest", () => {
    for (const command of ["nimbus.brief.decisions", "nimbus.brief.changelog"]) {
      expect(validateInbound({ type: "run", command })).toEqual({ kind: "run", command, args: [] });
      expect(validateInbound({ type: "run", command, args: [{ service: "pay" }] })).toEqual({
        kind: "run",
        command,
        args: [{ service: "pay" }],
      });
      expect(validateInbound({ type: "run", command, args: [target] }).kind).toBe("rejected");
      expect(validateInbound({ type: "run", command, args: [{ service: "a\nb" }] }).kind).toBe(
        "rejected",
      );
    }
  });

  test("parseServiceArg takes 1 to 64 characters with no control characters", () => {
    expect(parseServiceArg({ service: "pay" })).toEqual({ service: "pay" });
    expect(parseServiceArg({ service: "a".repeat(64) })).toEqual({ service: "a".repeat(64) });
    expect(parseServiceArg({ service: "a".repeat(65) })).toBeUndefined();
    expect(parseServiceArg({ service: "" })).toBeUndefined();
    expect(parseServiceArg({ service: "a\nb" })).toBeUndefined();
    expect(parseServiceArg({ service: "pay", extra: 1 })).toBeUndefined();
    expect(parseServiceArg("pay")).toBeUndefined();
    expect(parseServiceArg(undefined)).toBeUndefined();
  });

  test("glossary runs bare or with a plain { term }, and refuses the rest", () => {
    const command = "nimbus.brief.glossary";
    expect(validateInbound({ type: "run", command })).toEqual({ kind: "run", command, args: [] });
    expect(validateInbound({ type: "run", command, args: [{ term: "ledger" }] })).toEqual({
      kind: "run",
      command,
      args: [{ term: "ledger" }],
    });
    for (const bad of [
      { term: "a\nb" },
      { term: "" },
      { term: "x".repeat(65) },
      { service: "p" },
    ]) {
      expect(validateInbound({ type: "run", command, args: [bad] }).kind).toBe("rejected");
    }
  });

  test("parseTermArg takes 1 to 64 single-line characters", () => {
    expect(parseTermArg({ term: "idempotency key" })).toEqual({ term: "idempotency key" });
    expect(parseTermArg({ term: "x".repeat(65) })).toBeUndefined();
    expect(parseTermArg({ term: "a\u0007b" })).toBeUndefined();
    expect(parseTermArg({ term: "ok", extra: 1 })).toBeUndefined();
    expect(parseTermArg("ok")).toBeUndefined();
  });

  test("the on-call brief takes no arguments, like huddle", () => {
    const command = "nimbus.brief.oncall";
    expect(validateInbound({ type: "run", command })).toEqual({ kind: "run", command, args: [] });
    expect(validateInbound({ type: "run", command, args: [{ ref: "a.ts", line: 0 }] }).kind).toBe(
      "rejected",
    );
  });

  test("the team-day briefs take nothing from the webview", () => {
    for (const command of ["nimbus.brief.standup", "nimbus.brief.negotiate"])
      expect(validateInbound({ type: "run", command })).toEqual({ kind: "run", command, args: [] });
    expect(
      validateInbound({
        type: "run",
        command: "nimbus.brief.excellence",
        args: [{ service: "pay" }],
      }).kind,
    ).toBe("rejected");
    expect(
      validateInbound({
        type: "run",
        command: "nimbus.brief.negotiate",
        args: [{ personId: "x" }],
      }).kind,
    ).toBe("rejected");
  });

  test("that set is neither empty nor the whole catalog, so the test can fail", () => {
    const editorBacked = BRIEF_CATALOG.filter(takesTarget);
    expect(editorBacked.length).toBeGreaterThan(0);
    expect(editorBacked.length).toBeLessThan(BRIEF_CATALOG.length);
  });
});

const run = (command: string, args?: unknown) =>
  validateInbound({ type: "run", command, ...(args === undefined ? {} : { args }) });

describe("row actions", () => {
  test("a row command is no longer runnable from the webview", () => {
    for (const id of Object.values(ROW_COMMAND_IDS)) {
      expect(allowedCommandIds().has(id)).toBe(false);
      expect(run(id, [])).toEqual({ kind: "rejected", reason: `command not allowlisted: ${id}` });
    }
    expect(
      run("nimbus.context.goToProblem", [{ ref: "src/a.ts", line: 3, character: 0 }]).kind,
    ).toBe("rejected");
  });

  test("an act names a generation and a slot key, nothing else", () => {
    expect(validateInbound({ type: "act", generation: 3, key: "related:0" })).toEqual({
      kind: "act",
      generation: 3,
      key: "related:0",
    });
  });

  test.each([
    ["a numeric key", { key: 5 }],
    ["an empty key", { key: "" }],
    ["a key with a newline", { key: "related:0\nforged" }],
    ["a path for a key", { key: "../x" }],
    ["a key with no slot", { key: "related" }],
    ["a string generation", { generation: "3" }],
    ["a negative generation", { generation: -1 }],
    ["a fractional generation", { generation: 1.5 }],
    ["an extra url", { url: "https://evil.test" }],
  ])("refuses an act with %s", (_name, patch) => {
    expect(validateInbound({ type: "act", generation: 3, key: "related:0", ...patch }).kind).toBe(
      "rejected",
    );
  });

  test("refuses an act built over another prototype", () => {
    const forged = Object.assign(Object.create({ inherited: 1 }), {
      type: "act",
      generation: 3,
      key: "related:0",
    });
    expect(validateInbound(forged).kind).toBe("rejected");
  });
});

describe("Safe to deploy? prefill", () => {
  const PREFLIGHT = "nimbus.brief.preflight";

  test("accepts no argument, or one { ref }", () => {
    expect(run(PREFLIGHT, []).kind).toBe("run");
    expect(run(PREFLIGHT, [{ ref: "feat/x" }])).toEqual({
      kind: "run",
      command: PREFLIGHT,
      args: [{ ref: "feat/x" }],
    });
  });

  test.each([
    ["an empty ref", { ref: "" }],
    ["a blank ref", { ref: "  " }],
    ["a ref with a newline", { ref: "a\nb" }],
    ["a ref over 255 chars", { ref: "x".repeat(256) }],
    ["a numeric ref", { ref: 5 }],
    ["an editor target", { ref: "x", line: 1 }],
    ["a __proto__ key", JSON.parse('{"__proto__":{"p":1},"ref":"x"}') as unknown],
    ["a non-plain object", Object.create({ ref: "x" }) as unknown],
  ])("refuses %s", (_name, arg) => {
    expect(run(PREFLIGHT, [arg]).kind).toBe("rejected");
  });

  test("parsePreflightPrefill and isValidRef agree with the validator", () => {
    expect(parsePreflightPrefill({ ref: "main" })).toEqual({ ref: "main" });
    expect(parsePreflightPrefill({ ref: "" })).toBeUndefined();
    expect(parsePreflightPrefill("main")).toBeUndefined();
    expect(isValidRef("main")).toBe(true);
    expect(isValidRef("a\u007fb")).toBe(false);
  });
});

describe("editor targets, tightened", () => {
  test("a NaN line is refused, with the existing wording", () => {
    expect(run("nimbus.brief.why", [{ ref: "a", line: Number.NaN }])).toEqual({
      kind: "rejected",
      reason: "nimbus.brief.why needs { ref: string, line: number }",
    });
  });

  test("parseProblemTarget rebuilds or refuses", () => {
    expect(parseProblemTarget({ ref: "a", line: 0, character: 2 })).toEqual({
      ref: "a",
      line: 0,
      character: 2,
    });
    expect(parseProblemTarget({ ref: "a", line: 0 })).toBeUndefined();
  });
});
