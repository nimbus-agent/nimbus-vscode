import { describe, expect, test } from "vitest";

import { BRIEF_CATALOG, needsEditor } from "../../src/briefs/catalog.js";
import {
  allowedCommandIds,
  isValidRef,
  parsePreflightPrefill,
  parseProblemTarget,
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
describe("which commands may carry an editor target", () => {
  const target = { ref: "src/a.ts", line: 4 };

  test("accepts one exactly for the catalog commands needsEditor names", () => {
    const accepts = BRIEF_CATALOG.filter(
      (spec) =>
        validateInbound({ type: "run", command: spec.command, args: [target] }).kind === "run",
    ).map((spec) => spec.command);
    expect(accepts).toEqual(
      BRIEF_CATALOG.filter((spec) => needsEditor(spec)).map((s) => s.command),
    );
  });

  test("that set is neither empty nor the whole catalog, so the test can fail", () => {
    const editorBacked = BRIEF_CATALOG.filter((spec) => needsEditor(spec));
    expect(editorBacked.length).toBeGreaterThan(0);
    expect(editorBacked.length).toBeLessThan(BRIEF_CATALOG.length);
  });
});

const run = (command: string, args?: unknown) =>
  validateInbound({ type: "run", command, ...(args === undefined ? {} : { args }) });

describe("row commands", () => {
  const PROBLEM = "nimbus.context.goToProblem";

  test("every row command id is allowlisted", () => {
    for (const id of Object.values(ROW_COMMAND_IDS)) expect(allowedCommandIds().has(id)).toBe(true);
  });

  test("goToProblem accepts one well-formed target and rebuilds it", () => {
    const arg = { ref: "src/a.ts", line: 3, character: 0 };
    const result = run(PROBLEM, [arg]);
    expect(result).toEqual({ kind: "run", command: PROBLEM, args: [arg] });
    expect(result.kind === "run" && result.args[0]).not.toBe(arg);
  });

  test.each([
    ["no argument", []],
    [
      "two arguments",
      [
        { ref: "a", line: 1, character: 0 },
        { ref: "b", line: 1, character: 0 },
      ],
    ],
    ["a negative line", [{ ref: "a", line: -1, character: 0 }]],
    ["a fractional line", [{ ref: "a", line: 1.5, character: 0 }]],
    ["a NaN line", [{ ref: "a", line: Number.NaN, character: 0 }]],
    ["an infinite character", [{ ref: "a", line: 1, character: Number.POSITIVE_INFINITY }]],
    ["a missing character", [{ ref: "a", line: 1 }]],
    ["an extra key", [{ ref: "a", line: 1, character: 0, x: 1 }]],
    ["an array in place of the object", [["a", 1, 0]]],
    ["an empty ref", [{ ref: "", line: 1, character: 0 }]],
  ])("goToProblem refuses %s", (_name, args) => {
    expect(run(PROBLEM, args).kind).toBe("rejected");
  });

  test.each([
    ROW_COMMAND_IDS.reviewChanges,
    ROW_COMMAND_IDS.branchView,
    ROW_COMMAND_IDS.connectorsView,
  ])("%s takes no arguments", (id) => {
    expect(run(id, [])).toEqual({ kind: "run", command: id, args: [] });
    expect(run(id, [{}]).kind).toBe("rejected");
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
