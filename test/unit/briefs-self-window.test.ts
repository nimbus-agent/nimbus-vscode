import { describe, expect, it } from "vitest";
import { oncallMeta } from "../../src/briefs/oncall-input.js";
import {
  negotiateMeta,
  negotiateWindowItems,
  SELF_LOOKUP_OMISSION,
  standupMeta,
  standupWindowItems,
} from "../../src/briefs/self-window.js";

const row = (i: { label: string; description?: string; params: unknown; window: string }) => ({
  label: i.label,
  description: i.description,
  params: i.params,
  window: i.window,
});

describe("window items", () => {
  it("standup", () => {
    expect(standupWindowItems().map(row)).toEqual([
      {
        label: "Last 24 hours",
        description: "the Gateway's default",
        params: {},
        window: "last 24 hours",
      },
      {
        label: "Last 3 days",
        description: "covers a weekend",
        params: { sinceMs: 259_200_000 },
        window: "last 3 days",
      },
      {
        label: "Last 7 days",
        description: undefined,
        params: { sinceMs: 604_800_000 },
        window: "last 7 days",
      },
    ]);
  });
  it("negotiate", () => {
    expect(negotiateWindowItems().map(row)).toEqual([
      {
        label: "Last 90 days",
        description: "the Gateway's default",
        params: {},
        window: "last 90 days",
      },
      {
        label: "Last 6 months",
        description: undefined,
        params: { sinceMs: 15_552_000_000 },
        window: "last 6 months",
      },
      {
        label: "Last 12 months",
        description: undefined,
        params: { sinceMs: 31_536_000_000 },
        window: "last 12 months",
      },
    ]);
  });
});

describe("meta", () => {
  it("standup", () => {
    const w = standupWindowItems()[1];
    if (!w) throw new Error("missing");
    expect(standupMeta(w)).toEqual({
      action: "My standup (agents.standup)",
      files: [],
      inputs: ["window: last 3 days"],
      omissions: [SELF_LOOKUP_OMISSION],
    });
  });
  it("negotiate", () => {
    const w = negotiateWindowItems()[1];
    if (!w) throw new Error("missing");
    expect(negotiateMeta(w)).toEqual({
      action: "My contribution record (agents.negotiate)",
      files: [],
      inputs: ["window: last 6 months", "about: you"],
      omissions: [SELF_LOOKUP_OMISSION],
    });
  });
  it("on-call me still uses the shared omission", () => {
    expect(oncallMeta({ kind: "me" }).omissions).toEqual([SELF_LOOKUP_OMISSION]);
  });
});
