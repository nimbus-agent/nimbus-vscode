// Is this idle? and Safe to deploy?, which prompt for their input.

import { describe, expect, test } from "vitest";
import { createBriefCommands } from "../../src/briefs/commands.js";
import { harness } from "./helpers/briefs-commands-harness.js";

describe("janitor", () => {
  test("sends the prompted resource ref and idle days", async () => {
    const h = harness({}, undefined, ["svc/legacy", "30"]);
    await createBriefCommands(h.deps).janitor();
    expect(h.calls[0]?.brief).toBe("janitor");
    expect(h.calls[0]?.params).toEqual({ resourceRef: "svc/legacy", idleDays: 30 });
  });

  test("a blank idleDays omits the parameter", async () => {
    const h = harness({}, undefined, ["svc/legacy", ""]);
    await createBriefCommands(h.deps).janitor();
    expect(h.calls[0]?.params).toEqual({ resourceRef: "svc/legacy" });
  });

  test("the resource prompt prefills the active editor's relative ref", async () => {
    const h = harness({}, undefined, ["svc/legacy", ""]);
    await createBriefCommands(h.deps).janitor();
    expect(h.prefills[0]).toBe("src/a.ts");
  });

  test("no editor means no prefill, not a crash", async () => {
    const h = harness({ activeEditor: () => undefined }, undefined, ["svc/legacy", ""]);
    await createBriefCommands(h.deps).janitor();
    expect(h.prefills[0]).toBeUndefined();
    expect(h.calls[0]?.params).toEqual({ resourceRef: "svc/legacy" });
  });

  test("dismissing the first prompt sends nothing and shows no error", async () => {
    const h = harness({}, undefined, [undefined]);
    await createBriefCommands(h.deps).janitor();
    expect(h.calls).toEqual([]);
    expect(h.errors).toEqual([]);
  });

  // showInputBox returns undefined for Escape and "" for Enter-on-blank. Those
  // mean opposite things here, and collapsing them would send a brief the user
  // was trying to cancel — with no modal to catch it if they ticked
  // "Always send Agent Briefs here".
  test("escaping the idle-days prompt cancels instead of sending the default", async () => {
    const h = harness({}, undefined, ["svc/legacy", undefined]);
    await createBriefCommands(h.deps).janitor();
    expect(h.calls).toEqual([]);
    expect(h.errors).toEqual([]);
  });

  test("idleDays rejects anything that is not a positive whole number", async () => {
    const h = harness({}, undefined, ["svc/legacy", ""]);
    await createBriefCommands(h.deps).janitor();
    const validate = h.validators[1];
    expect(validate?.("")).toBeUndefined();
    expect(validate?.("30")).toBeUndefined();
    expect(validate?.("-5")).toBeTypeOf("string");
    expect(validate?.("2.5")).toBeTypeOf("string");
    expect(validate?.("0")).toBeTypeOf("string");
    expect(validate?.("abc")).toBeTypeOf("string");
  });

  test("idleDays rejects a digit string too long to be a safe integer", async () => {
    const h = harness({}, undefined, ["svc/legacy", ""]);
    await createBriefCommands(h.deps).janitor();
    const validate = h.validators[1];
    // Matches POSITIVE_INT (all digits, no leading zero) but Number() of it
    // loses precision — must not be forwarded to the IPC payload.
    expect(validate?.("99999999999999999999")).toBeTypeOf("string");
  });

  test("the manifest names the resource, not a file path", async () => {
    const h = harness({}, undefined, ["svc/legacy", ""]);
    await createBriefCommands(h.deps).janitor();
    expect(h.calls[0]?.meta).toEqual({
      action: "Is this idle? (agents.janitor)",
      files: [
        { name: "svc/legacy", note: "the extension sends this path, not the file's contents" },
      ],
      omissions: [],
    });
  });
});

describe("preflight", () => {
  test("a prefill puts the branch in the ref prompt", async () => {
    const h = harness({}, undefined, ["feat/x", "billing"]);
    await createBriefCommands(h.deps).preflight({ ref: "feat/x" });
    expect(h.prefills[0]).toBe("feat/x");
    expect(h.calls[0]?.params).toEqual({ ref: "feat/x", namespace: "billing" });
  });

  test("a prefill does not stop an emptied answer from cancelling", async () => {
    const h = harness({}, undefined, [""]);
    await createBriefCommands(h.deps).preflight({ ref: "feat/x" });
    expect(h.calls).toEqual([]);
  });

  test("with no prefill the ref prompt starts empty", async () => {
    const h = harness({}, undefined, ["release-1.4", "billing"]);
    await createBriefCommands(h.deps).preflight();
    expect(h.prefills[0]).toBeUndefined();
  });

  test("sends the prompted ref and namespace", async () => {
    const h = harness({}, undefined, ["release-1.4", "billing"]);
    await createBriefCommands(h.deps).preflight();
    expect(h.calls[0]?.params).toEqual({ ref: "release-1.4", namespace: "billing" });
  });

  test("an empty namespace cancels rather than sending a guess", async () => {
    const h = harness({}, undefined, ["release-1.4", ""]);
    await createBriefCommands(h.deps).preflight();
    expect(h.calls).toEqual([]);
    expect(h.errors).toEqual([]);
  });

  test("the namespace prompt prefills the setting when nothing is remembered", async () => {
    const h = harness({}, undefined, ["release-1.4", "billing"]);
    await createBriefCommands(h.deps).preflight();
    expect(h.prefills[1]).toBe("from-setting");
  });

  test("a remembered namespace beats the setting", async () => {
    const h = harness(
      { namespaces: { recall: () => "remembered-ns", remember: async () => undefined } },
      undefined,
      ["release-1.4", "billing"],
    );
    await createBriefCommands(h.deps).preflight();
    expect(h.prefills[1]).toBe("remembered-ns");
  });

  test("the namespace is remembered only after the send succeeds", async () => {
    const failed = harness({}, new Error("gateway down"), ["release-1.4", "billing"]);
    await createBriefCommands(failed.deps).preflight();
    expect(failed.remembered()).toBeUndefined();

    const ok = harness({}, undefined, ["release-1.4", "billing"]);
    await createBriefCommands(ok.deps).preflight();
    expect(ok.remembered()).toBe("billing");
  });

  test("dismissing the ref prompt cancels before the namespace is ever asked for", async () => {
    const h = harness({}, undefined, [undefined]);
    await createBriefCommands(h.deps).preflight();
    expect(h.prompts).toEqual(["Ref to pre-flight (branch, tag or commit)"]);
    expect(h.calls).toEqual([]);
    expect(h.errors).toEqual([]);
  });

  test("a disconnected client is reported, and nothing is remembered or opened", async () => {
    const h = harness({ briefs: () => undefined }, undefined, ["release-1.4", "billing"]);
    await createBriefCommands(h.deps).preflight();
    expect(h.errors).toEqual(["Nimbus: not connected to the Gateway."]);
    expect(h.remembered()).toBeUndefined();
    expect(h.opened).toEqual([]);
  });

  test("a successful pre-flight opens its rendered result", async () => {
    const h = harness({}, undefined, ["release-1.4", "billing"]);
    await createBriefCommands(h.deps).preflight();
    expect(h.opened).toEqual([
      {
        title: "Nimbus — Safe to deploy?.md",
        content:
          "No failures reported for `release-1.4` in `billing`.\n\nNo downstreams answered, so nothing was actually checked.",
      },
    ]);
  });
});
