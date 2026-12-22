// How the On-call brief reports a refusal or a failure.

import { AgentTimeoutError } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  CHOOSE,
  ONCALL_AGENT_UNSUPPORTED,
  ONCALL_LATCH_METHOD,
  runOncallBrief,
} from "../../src/briefs/oncall-command.js";
import { EgressCancelled, GatewayNotConnected } from "../../src/egress/gated-client.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import {
  BRIEF,
  ME_LABEL,
  NOT_CONNECTED,
  PD,
  SERVICE_LABEL,
  setup,
} from "./helpers/briefs-oncall-harness.js";

const CLI_FLAG = "--incident";

const rpc = (code: number, message: string) => Object.assign(new Error(message), { code });

const shown = (t: ReturnType<typeof setup>): string =>
  t.messages.map(([, m, items]) => [m, ...items].join(" ")).join("\n");

describe("errors", () => {
  it("a cancel at the preview shows nothing", async () => {
    const t = setup({ picks: [ME_LABEL], answers: [new EgressCancelled()] });
    await runOncallBrief(t.deps);
    expect(t.messages).toHaveLength(0);
    expect(t.opened).toHaveLength(0);
  });

  it("GatewayNotConnected says not connected, no buttons", async () => {
    const t = setup({ picks: [ME_LABEL], answers: [new GatewayNotConnected()] });
    await runOncallBrief(t.deps);
    expect(t.messages).toEqual([[expect.any(String), NOT_CONNECTED, []]]);
  });

  it("no active incident after {}: information, with Choose an Incident…", async () => {
    const t = setup({
      picks: [ME_LABEL],
      answers: [rpc(-32000, `ERR_ONCALL_NO_ACTIVE_INCIDENT: none; pass ${CLI_FLAG} <id>`)],
    });
    await runOncallBrief(t.deps);
    expect(CHOOSE).toBe("Choose an Incident…");
    expect(t.messages).toEqual([
      [
        "info",
        "No active incident is assigned to you in the Nimbus index. The index counts an incident active until it has synced it resolved.",
        [CHOOSE],
      ],
    ]);
    expect(shown(t)).not.toContain(CLI_FLAG);
    expect(t.logs.join("\n")).toContain(CLI_FLAG);
  });

  it("no active incident after a service: information naming it", async () => {
    const t = setup({
      picks: [SERVICE_LABEL],
      inputs: ["pay"],
      answers: [rpc(-32000, `ERR_ONCALL_NO_ACTIVE_INCIDENT: use ${CLI_FLAG}`)],
    });
    await runOncallBrief(t.deps);
    expect(t.messages).toEqual([
      ["info", "No active incident on pay in the Nimbus index.", [CHOOSE]],
    ]);
    expect(shown(t)).not.toContain(CLI_FLAG);
  });

  it("identity unresolved: a warning naming me_person_id, with Choose an Incident…", async () => {
    const t = setup({
      picks: [ME_LABEL],
      answers: [rpc(-32000, `ERR_ONCALL_IDENTITY_UNRESOLVED: pass ${CLI_FLAG}`)],
    });
    await runOncallBrief(t.deps);
    expect(t.messages).toHaveLength(1);
    const [kind, m, items] = t.messages[0] ?? ["", "", []];
    expect(kind).toBe("warn");
    expect(m).toContain("Nimbus could not tell which indexed person you are");
    expect(m).toContain("me_person_id");
    expect(m).not.toContain("mePersonId");
    expect(m).toContain("under [user] in nimbus.toml");
    expect(m).toContain("nimbus people list");
    expect(items).toEqual([CHOOSE]);
    expect(shown(t)).not.toContain(CLI_FLAG);
    expect(t.logs.join("\n")).toContain(CLI_FLAG);
  });

  it("incident not found: information, with Choose an Incident…", async () => {
    const t = setup({
      rows: new Map([["row1", PD]]),
      answers: [rpc(-32000, `ERR_ONCALL_INCIDENT_NOT_FOUND: try ${CLI_FLAG}`)],
    });
    await runOncallBrief(t.deps, { id: "row1" });
    expect(t.messages).toEqual([
      ["info", "That incident is no longer in the Nimbus index.", [CHOOSE]],
    ]);
    expect(shown(t)).not.toContain(CLI_FLAG);
  });

  it("-32602: the Gateway's message on one line, no Retry", async () => {
    const t = setup({ picks: [ME_LABEL], answers: [rpc(-32602, "bad\nparams")] });
    await runOncallBrief(t.deps);
    expect(t.messages).toEqual([[expect.any(String), "bad params", []]]);
  });

  it("-32602: a long message is clamped", async () => {
    const t = setup({ picks: [ME_LABEL], answers: [rpc(-32602, "x".repeat(5000))] });
    await runOncallBrief(t.deps);
    expect(t.messages[0]?.[1]).toBe(`${"x".repeat(80)}…`);
  });

  it("a generic failure's message is clamped to 80", async () => {
    const t = setup({ picks: [ME_LABEL], answers: [new Error("y".repeat(5000))] });
    await runOncallBrief(t.deps);
    expect(t.messages[0]?.[1]).toBe(`Nimbus On-call brief failed: ${"y".repeat(80)}…`);
  });

  it("no active incident after an incidentId reads as not found", async () => {
    const t = setup({
      rows: new Map([["row1", PD]]),
      answers: [rpc(-32000, `ERR_ONCALL_NO_ACTIVE_INCIDENT: use ${CLI_FLAG}`)],
    });
    await runOncallBrief(t.deps, { id: "row1" });
    expect(t.messages).toEqual([
      ["info", "That incident is no longer in the Nimbus index.", [CHOOSE]],
    ]);
  });

  it("an ERR_ONCALL_* token under another code is still a refusal, its text never shown", async () => {
    for (const code of [-32603, -32602, 1]) {
      const t = setup({
        picks: [ME_LABEL],
        answers: [rpc(code, `ERR_ONCALL_IDENTITY_UNRESOLVED: pass ${CLI_FLAG}`)],
      });
      await runOncallBrief(t.deps);
      expect(t.messages[0]?.[0]).toBe("warn");
      expect(t.messages[0]?.[2]).toEqual([CHOOSE]);
      expect(shown(t)).not.toContain(CLI_FLAG);
    }
  });

  it("-32601: latched and said; the next run stops before the pick", async () => {
    const latch = createUnsupportedLatch();
    const t = setup({ latch, picks: [ME_LABEL], answers: [rpc(-32601, "Method not found")] });
    await runOncallBrief(t.deps);
    expect(t.messages.map(([, m, items]) => [m, items])).toEqual([[ONCALL_AGENT_UNSUPPORTED, []]]);
    expect(latch.get(ONCALL_LATCH_METHOD)).toBe(ONCALL_AGENT_UNSUPPORTED);
    const again = setup({ latch, picks: [ME_LABEL] });
    await runOncallBrief(again.deps);
    expect(again.pickCalls).toHaveLength(0);
  });

  it("a timeout offers Retry, which re-sends the same params through the gate", async () => {
    const t = setup({
      rows: new Map([["row1", PD]]),
      answers: [new AgentTimeoutError("oncall" as never, "", 120_000), BRIEF],
      buttons: ["Retry"],
    });
    await runOncallBrief(t.deps, { id: "row1" });
    expect(t.messages).toEqual([
      [expect.any(String), "The on-call brief did not answer within 2 minutes.", ["Retry"]],
    ]);
    expect(t.gatedCalls.map((c) => c.params)).toEqual([
      { incidentId: "pagerduty:Q1" },
      { incidentId: "pagerduty:Q1" },
    ]);
    expect(t.opened).toHaveLength(1);
  });

  it("anything else: Nimbus On-call brief failed, with Retry; dismissing stops", async () => {
    const t = setup({ picks: [ME_LABEL], answers: [new Error("kaput\nsoon")] });
    await runOncallBrief(t.deps);
    expect(t.messages).toEqual([
      [expect.any(String), "Nimbus On-call brief failed: kaput soon", ["Retry"]],
    ]);
    expect(t.gatedCalls).toHaveLength(1);
    expect(t.opened).toHaveLength(0);
  });

  it("an unknown -32000 token is an ordinary failure with Retry", async () => {
    const t = setup({ picks: [ME_LABEL], answers: [rpc(-32000, "ERR_SOMETHING_ELSE: hm")] });
    await runOncallBrief(t.deps);
    expect(t.messages[0]?.[1]).toBe("Nimbus On-call brief failed: ERR_SOMETHING_ELSE: hm");
    expect(t.messages[0]?.[2]).toEqual(["Retry"]);
  });

  it("Choose an Incident… reopens the pick, and the new choice goes through the gate", async () => {
    const t = setup({
      picks: [ME_LABEL, "Queue lag"],
      answers: [rpc(-32000, "ERR_ONCALL_NO_ACTIVE_INCIDENT: none"), BRIEF],
      buttons: [CHOOSE],
    });
    await runOncallBrief(t.deps);
    expect(t.pickCalls).toHaveLength(2);
    expect(t.gatedCalls.map((c) => c.params)).toEqual([{}, { incidentId: "pagerduty:Q2" }]);
    expect(t.opened).toHaveLength(1);
  });

  it("Choose an Incident… then Escape sends nothing more", async () => {
    const t = setup({
      rows: new Map([["row1", PD]]),
      picks: [undefined],
      answers: [rpc(-32000, "ERR_ONCALL_INCIDENT_NOT_FOUND: gone")],
      buttons: [CHOOSE],
    });
    await runOncallBrief(t.deps, { id: "row1" });
    expect(t.pickCalls).toHaveLength(1);
    expect(t.gatedCalls).toHaveLength(1);
    expect(t.opened).toHaveLength(0);
  });
});
