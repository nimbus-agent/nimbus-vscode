import { describe, expect, it } from "vitest";
import {
  ONCALL_AGENT_UNSUPPORTED,
  ONCALL_LATCH_METHOD,
  ONCALL_PROGRESS,
  runOncallBrief,
} from "../../src/briefs/oncall-command.js";
import { renderOncall } from "../../src/briefs/render-oncall.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import {
  BRIEF,
  JIRA,
  ME_LABEL,
  NOT_CONNECTED,
  NOW,
  PD,
  SERVICE_LABEL,
  setup,
} from "./helpers/briefs-oncall-harness.js";

describe("before anything is asked", () => {
  it("a latched agents.oncall is said before the list, the pick or the gate", async () => {
    const latch = createUnsupportedLatch();
    latch.set(ONCALL_LATCH_METHOD, ONCALL_AGENT_UNSUPPORTED);
    const t = setup({ latch, picks: [ME_LABEL] });
    await runOncallBrief(t.deps);
    expect(ONCALL_LATCH_METHOD).toBe("agents.oncall");
    expect(t.messages.map(([, m]) => m)).toEqual([
      "This Gateway has no on-call agent — update the Nimbus Gateway (7.22 or later).",
    ]);
    expect(t.listCalls()).toBe(0);
    expect(t.pickCalls).toHaveLength(0);
    expect(t.gatedCalls).toHaveLength(0);
  });

  it("disconnected: says so, and lists, picks and sends nothing", async () => {
    const t = setup({ connected: false, picks: [ME_LABEL] });
    await runOncallBrief(t.deps);
    expect(t.messages.map(([, m]) => m)).toEqual([NOT_CONNECTED]);
    expect(t.listCalls()).toBe(0);
    expect(t.pickCalls).toHaveLength(0);
    expect(t.gatedCalls).toHaveLength(0);
  });
});

describe("choosing what to brief", () => {
  it("a row on a PagerDuty record sends its trigger item, with no pick", async () => {
    const t = setup({ rows: new Map([["row1", PD]]) });
    await runOncallBrief(t.deps, { id: "row1" });
    expect(t.pickCalls).toHaveLength(0);
    expect(t.listCalls()).toBe(0);
    expect(t.gatedCalls).toHaveLength(1);
    expect(t.gatedCalls[0]?.params).toEqual({ incidentId: "pagerduty:Q1" });
    expect(t.gatedCalls[0]?.title).toBe(ONCALL_PROGRESS);
    expect(ONCALL_PROGRESS).toBe("Nimbus: building the on-call brief…");
  });

  it("a non-PagerDuty or unknown row falls back to the pick", async () => {
    for (const arg of [{ id: "jira" }, { id: "nope" }, undefined, "x"]) {
      const t = setup({ rows: new Map([["jira", JIRA]]), picks: [ME_LABEL] });
      await runOncallBrief(t.deps, arg);
      expect(t.pickCalls).toHaveLength(1);
      expect(t.gatedCalls.map((c) => c.params)).toEqual([{}]);
    }
  });

  it("the pick lists PagerDuty records; choosing one sends its trigger item", async () => {
    const t = setup({ picks: ["Queue lag"] });
    await runOncallBrief(t.deps);
    expect(t.pickCalls[0]?.labels).toContain("Checkout is down");
    expect(t.pickCalls[0]?.labels).toContain(SERVICE_LABEL);
    expect(t.gatedCalls.map((c) => c.params)).toEqual([{ incidentId: "pagerduty:Q2" }]);
  });

  it("a failed list still offers me and a service", async () => {
    const t = setup({ listFails: "boom", picks: [ME_LABEL] });
    await runOncallBrief(t.deps);
    expect(t.pickCalls[0]?.labels[0]).toBe(ME_LABEL);
    expect(t.gatedCalls.map((c) => c.params)).toEqual([{}]);
  });

  it("Escape at the pick sends nothing", async () => {
    const t = setup({ picks: [undefined] });
    await runOncallBrief(t.deps);
    expect(t.gatedCalls).toHaveLength(0);
    expect(t.messages).toHaveLength(0);
  });

  it("A service… is prefilled with the first declared service and validated", async () => {
    const t = setup({ picks: [SERVICE_LABEL], inputs: ["  pay  "], firstService: "pay" });
    await runOncallBrief(t.deps);
    expect(t.inputCalls[0]?.value).toBe("pay");
    expect(t.inputCalls[0]?.validateInput("")).toBe("Enter a service id.");
    expect(t.inputCalls[0]?.validateInput("x".repeat(65))).toBe("At most 64 characters.");
    expect(t.inputCalls[0]?.validateInput("pay")).toBeUndefined();
    expect(t.gatedCalls.map((c) => c.params)).toEqual([{ service: "pay" }]);
  });

  it("A service… with no declared service is prefilled empty", async () => {
    const t = setup({ picks: [SERVICE_LABEL], inputs: ["auth"] });
    await runOncallBrief(t.deps);
    expect(t.inputCalls[0]?.value).toBe("");
    expect(t.gatedCalls.map((c) => c.params)).toEqual([{ service: "auth" }]);
  });

  it("Escape at the service box sends nothing", async () => {
    const t = setup({ picks: [SERVICE_LABEL], inputs: [undefined] });
    await runOncallBrief(t.deps);
    expect(t.gatedCalls).toHaveLength(0);
  });

  it("an invalid service that slips past the box sends nothing", async () => {
    const t = setup({ picks: [SERVICE_LABEL], inputs: ["a\nb"] });
    await runOncallBrief(t.deps);
    expect(t.gatedCalls).toHaveLength(0);
  });

  it("the gate's meta names what is sent", async () => {
    const t = setup({ picks: [ME_LABEL] });
    await runOncallBrief(t.deps);
    expect(t.gatedCalls[0]?.meta).toMatchObject({
      action: "On-call brief",
      inputs: ["the incidents assigned to you"],
    });
  });
});

describe("the tab", () => {
  it("opens On-call brief.md with the rendered brief", async () => {
    const t = setup({ picks: [ME_LABEL] });
    await runOncallBrief(t.deps);
    expect(t.opened).toEqual([["On-call brief.md", renderOncall(BRIEF, NOW, t.deps.safeUrl)]]);
    expect(t.messages).toHaveLength(0);
  });

  it("a failing open is not a Gateway failure: no second send, no Retry", async () => {
    const t = setup({ picks: [ME_LABEL], openFails: new Error("tab\nbroke"), buttons: ["Retry"] });
    await runOncallBrief(t.deps);
    expect(t.gatedCalls).toHaveLength(1);
    for (const [, , items] of t.messages) expect(items).not.toContain("Retry");
    expect(t.messages.every(([, m]) => !m.includes("\n"))).toBe(true);
    expect(t.messages).toEqual([
      ["error", "The on-call brief arrived but could not be shown: tab broke", []],
    ]);
  });
});

describe("the shared refusal sentences", () => {
  it("maps the Gateway's on-call refusals, and nothing else", async () => {
    const { oncallRefusal, ONCALL_TIMEOUT_MESSAGE } = await import(
      "../../src/briefs/oncall-command.js"
    );
    const r = oncallRefusal("ERR_ONCALL_NO_ACTIVE_INCIDENT", { service: "pay" });
    expect(r?.kind).toBe("info");
    expect(r?.message).toContain("pay");
    expect(oncallRefusal("ERR_ONCALL_IDENTITY_UNRESOLVED", {})?.kind).toBe("warn");
    expect(oncallRefusal("ERR_OTHER", {})).toBeUndefined();
    expect(oncallRefusal(undefined, {})).toBeUndefined();
    expect(ONCALL_TIMEOUT_MESSAGE).toBe("The on-call brief did not answer within 2 minutes.");
  });

  it("exports the standup identity token and the undeclared phrase", async () => {
    const m = await import("../../src/briefs/team-day-commands.js");
    expect(m.STANDUP_IDENTITY_TOKEN).toBe("ERR_STANDUP_IDENTITY_UNRESOLVED");
    expect(m.NOT_DECLARED).toBe("is not a declared service");
  });
});
