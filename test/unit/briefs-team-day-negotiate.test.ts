// My contribution record.

import { AgentTimeoutError, type NegotiateBrief } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { OTHER_SUBJECT, renderNegotiate } from "../../src/briefs/render-negotiate.js";
import { negotiateMeta } from "../../src/briefs/self-window.js";
import { NEGOTIATE, NOW, RETRY, rpc, setup } from "./helpers/briefs-team-day-harness.js";

const OTHER = {
  ...NEGOTIATE,
  subject: { personId: "p_zed", displayName: "Zed Secretname", source: "explicit", isOther: true },
} as unknown as NegotiateBrief;

describe("My contribution record", () => {
  it("offers the window items and sends params, meta and progress title", async () => {
    const t = setup({ picks: ["Last 6 months"] });
    await t.commands.negotiate();
    expect(t.pickCalls[0]?.labels).toEqual(["Last 90 days", "Last 6 months", "Last 12 months"]);
    expect(t.gatedCalls).toHaveLength(1);
    const call = t.gatedCalls[0];
    expect(call?.kind).toBe("negotiate");
    expect(call?.params).toEqual({ sinceMs: 15_552_000_000 });
    expect(call?.title).toBe("Nimbus: gathering your contribution record…");
    expect(call?.meta).toEqual(negotiateMeta({ label: "", params: {}, window: "last 6 months" }));
    const rendered = renderNegotiate(NEGOTIATE, NOW, t.deps.safeUrl);
    expect(t.opened).toEqual([["Nimbus — My contribution record.md", rendered?.markdown]]);
    expect(t.logs.some(([l, m]) => l === "info" && m.includes("Pass --person"))).toBe(true);
    expect(t.selves).toEqual([{ personId: "p_me", displayName: "Dana" }]);
  });

  it("ignores any argument a caller passes", async () => {
    const t = setup({ picks: ["Last 90 days"] });
    await (t.commands.negotiate as (a?: unknown) => Promise<void>)({ personId: "x" });
    expect(t.gatedCalls.map((c) => c.params)).toEqual([{}]);
  });

  it("a record about someone else: warned, not opened, logged without a name", async () => {
    const t = setup({ picks: ["Last 90 days"], answers: [OTHER] });
    await t.commands.negotiate();
    expect(t.messages).toEqual([["warn", OTHER_SUBJECT, []]]);
    expect(t.opened).toHaveLength(0);
    expect(t.selves).toHaveLength(0);
    expect(t.logs.length).toBeGreaterThan(0);
    const all = t.logs.map(([, m]) => m).join("\n");
    expect(all).not.toContain("Zed");
    expect(all).not.toContain("p_zed");
  });

  it("an unresolved you: the dropped missing_user_identity gap is logged at info", async () => {
    const unresolved = {
      ...NEGOTIATE,
      gaps: [
        {
          category: "missing_user_identity",
          detail: "No user identity",
          remediation: "set [user] me_person_id",
        },
      ],
      subject: { personId: null, displayName: null, source: "unresolved", isOther: false },
    } as unknown as NegotiateBrief;
    const t = setup({ picks: ["Last 90 days"], answers: [unresolved] });
    await t.commands.negotiate();
    expect(t.opened).toHaveLength(1);
    expect(t.opened[0]?.[1]).not.toContain("No user identity");
    expect(
      t.logs.some(
        ([l, m]) =>
          l === "info" && m.includes("agents.negotiate") && m.includes("No user identity"),
      ),
    ).toBe(true);
    expect(t.selves).toEqual([{ personId: null, displayName: null }]);
  });

  it("Escape at the window sends nothing", async () => {
    const t = setup({ picks: [undefined] });
    await t.commands.negotiate();
    expect(t.gatedCalls).toHaveLength(0);
    expect(t.opened).toHaveLength(0);
  });

  it("open rejects: one error, no Retry, onSelf not called", async () => {
    const t = setup({ picks: ["Last 90 days"], openFails: new Error("nope") });
    await t.commands.negotiate();
    expect(t.messages).toHaveLength(1);
    expect(t.messages[0]?.[1]).toContain("arrived but could not be shown");
    expect(t.messages[0]?.[2]).toEqual([]);
    expect(t.selves).toHaveLength(0);
    expect(t.gatedCalls).toHaveLength(1);
  });

  it("a timeout names the brief, and Retry re-sends", async () => {
    const t = setup({
      picks: ["Last 90 days"],
      answers: [new AgentTimeoutError("negotiate" as never, "", 120_000)],
      buttons: [RETRY],
    });
    await t.commands.negotiate();
    expect(t.messages[0]?.[1]).toBe("My contribution record did not answer within 2 minutes.");
    expect(t.gatedCalls).toHaveLength(2);
  });

  it("an identity token on negotiate is just a failure", async () => {
    const t = setup({
      picks: ["Last 90 days"],
      answers: [rpc(-32000, "ERR_STANDUP_IDENTITY_UNRESOLVED: x")],
    });
    await t.commands.negotiate();
    expect(t.messages[0]?.[1]).toContain("Nimbus My contribution record failed:");
  });
});
