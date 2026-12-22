import type { IncidentListResult, IncidentSummary } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import { NO_DATA_ROW } from "../../src/incidents/list.js";
import {
  CASCADE_NONE,
  CASCADE_UNREAD,
  CASCADE_UNSUPPORTED,
  type CascadeOutcome,
  cascadeOutcome,
} from "../../src/incidents/render-cascade.js";
import { spyLogger } from "./helpers/fake-loggers.js";

const summary = (id: string, title: string): IncidentSummary => ({
  id,
  triggerItemId: `pagerduty:${id}`,
  triggerService: "pagerduty",
  service: "pay",
  title,
  severity: "p1",
  status: "open",
  openedAtMs: 0,
  version: 1,
  assembledAtMs: 0,
  checkedAtMs: 0,
});

const RECORDS = [summary("inc_a", "Pay *5xx*")];

function result(groups: unknown, records = RECORDS): IncidentListResult {
  return {
    status: "ok",
    records,
    sources: [],
    groups: groups as Record<string, unknown>[] | null,
  };
}

function tab(o: CascadeOutcome): string {
  if (o.kind !== "tab") throw new Error(`expected a tab, got ${JSON.stringify(o)}`);
  return o.markdown;
}

describe("cascadeOutcome: messages", () => {
  it("no incident source", () => {
    expect(cascadeOutcome({ status: "no_data", records: [], sources: [] }, spyLogger())).toEqual({
      kind: "message",
      text: NO_DATA_ROW,
    });
  });
  it("a Gateway that does not report groups", () => {
    expect(cascadeOutcome({ status: "ok", records: [], sources: [] }, spyLogger())).toEqual({
      kind: "message",
      text: CASCADE_UNSUPPORTED,
    });
  });
  it("groups null or not an array", () => {
    expect(cascadeOutcome(result(null), spyLogger())).toEqual({
      kind: "message",
      text: CASCADE_UNREAD,
    });
    expect(cascadeOutcome(result("x"), spyLogger())).toEqual({
      kind: "message",
      text: CASCADE_UNREAD,
    });
  });
  it("no group", () => {
    expect(cascadeOutcome(result([]), spyLogger())).toEqual({
      kind: "message",
      text: CASCADE_NONE,
    });
  });
  it("only entries that are not groups", () => {
    expect(cascadeOutcome(result(["x", null, [1]]), spyLogger())).toEqual({
      kind: "message",
      text: CASCADE_UNREAD,
    });
  });
});

describe("cascadeOutcome: the tab", () => {
  it("a group with Markdown: the incidents named, the Markdown fenced", () => {
    const md = tab(
      cascadeOutcome(
        result([{ markdown: "**two** incidents", records: ["inc_a", "inc_b"] }]),
        spyLogger(),
      ),
    );
    expect(md).toContain("## Group 1");
    expect(md).toContain("- Pay \\*5xx\\* · `inc_a`");
    expect(md).toContain("- `inc_b`");
    const lines = md.split("\n");
    const at = lines.indexOf("**two** incidents");
    expect(at).toBeGreaterThan(0);
    expect(lines[at - 1]).toMatch(/^```/);
  });

  it("ids as objects under ids; the group as JSON", () => {
    const md = tab(cascadeOutcome(result([{ ids: [{ id: "inc_a" }], score: 3 }]), spyLogger()));
    expect(md).toContain("Pay \\*5xx\\*");
    expect(md).toContain('"score": 3');
    expect(md).toContain("```json");
  });

  it("recordIds is read too", () => {
    const md = tab(cascadeOutcome(result([{ recordIds: ["inc_a"] }]), spyLogger()));
    expect(md).toContain("Pay \\*5xx\\*");
  });

  it("an id is one line", () => {
    const md = tab(cascadeOutcome(result([{ records: ["inc_x\nbad"] }]), spyLogger()));
    expect(md).toContain("- `inc_x bad`");
  });

  it("a fence inside a group is out-fenced", () => {
    const md = tab(cascadeOutcome(result([{ markdown: "a\n```\nb" }]), spyLogger()));
    expect(md).toContain("````");
  });

  it("a long group is cut", () => {
    const md = tab(cascadeOutcome(result([{ markdown: "x\n".repeat(6_000) }]), spyLogger()));
    expect(md).toContain("… (cut)");
  });

  it("at most 50 groups", () => {
    const groups = Array.from({ length: 51 }, (_, i) => ({ markdown: `g${i}` }));
    const md = tab(cascadeOutcome(result(groups), spyLogger()));
    expect(md.match(/^## Group /gm)).toHaveLength(50);
    expect(md).toContain("+1 more group");
  });

  it("entries that are not groups are skipped and not counted", () => {
    const md = tab(cascadeOutcome(result(["x", { markdown: "real" }, null]), spyLogger()));
    expect(md.match(/^## Group /gm)).toHaveLength(1);
    expect(md).not.toContain("more group");
  });

  it("a read at its 200 cap says titles may be missing", () => {
    const many = Array.from({ length: 200 }, (_, i) => summary(`inc_${i}`, `t${i}`));
    const md = tab(cascadeOutcome(result([{ records: ["inc_0"] }], many), spyLogger()));
    expect(md).toContain("may be missing");
  });

  it("a group naming no records: its key names at debug, never its values", () => {
    const l = spyLogger();
    cascadeOutcome(result([{ members: ["secret-value"], window: 30 }]), l);
    expect(l.debug).toHaveBeenCalledWith(expect.stringContaining("members, window"));
    expect(l.debug).not.toHaveBeenCalledWith(expect.stringContaining("secret-value"));
  });

  it("a group that cannot be shown as JSON", () => {
    const md = tab(cascadeOutcome(result([{ n: BigInt(1) }]), spyLogger()));
    expect(md).toContain("(could not show this group)");
  });
});

describe("cascadeOutcome: the debug line", () => {
  it("a group's key names are one clamped line", () => {
    const l = spyLogger();
    const g: Record<string, unknown> = { "a\nFAKE LOG LINE": 1 };
    for (let i = 0; i < 100; i++) g[`key${i}`] = i;
    cascadeOutcome(result([g]), l);
    const line = String(vi.mocked(l.debug).mock.calls[0]?.[0] ?? "");
    expect(line).not.toContain("\n");
    expect(line.length).toBeLessThan(400);
  });
});
