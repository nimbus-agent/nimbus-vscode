import type {
  IncidentCascadeGroup,
  IncidentCascadeMember,
  IncidentCascadeReason,
  IncidentListResult,
  IncidentSummary,
} from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { NO_DATA_ROW } from "../../src/incidents/list.js";
import {
  CASCADE_NONE,
  CASCADE_UNREAD,
  CASCADE_UNSUPPORTED,
  cascadeOutcome,
} from "../../src/incidents/render-cascade.js";

const NOW = Date.UTC(2026, 11, 23, 12);
const OPENED = NOW - 3_600_000;

const summary = (id: string, over: Partial<IncidentSummary> = {}): IncidentSummary => ({
  id,
  triggerItemId: `pagerduty:${id}`,
  triggerService: "pagerduty",
  service: "pay",
  title: `title of ${id}`,
  severity: "p1",
  status: "open",
  openedAtMs: OPENED,
  version: 1,
  assembledAtMs: 0,
  checkedAtMs: 0,
  ...over,
});

const member = (over: Partial<IncidentCascadeMember> = {}): IncidentCascadeMember => ({
  recordId: "inc_a",
  role: "root",
  reason: { kind: "declared_dependency", dependents: 1 },
  title: "Pay *5xx*",
  source: "sentry",
  service: "pay",
  openedAtMs: OPENED,
  ...over,
});

const group = (over: Partial<IncidentCascadeGroup> = {}): IncidentCascadeGroup => ({
  root: "inc_a",
  members: [member()],
  reachCapped: false,
  relation: "declared",
  relationLabel: "label",
  ...over,
});

const list = (over: Partial<IncidentListResult> = {}): IncidentListResult => ({
  status: "ok",
  records: [],
  sources: [],
  ...over,
});

function tab(groups: IncidentCascadeGroup[], records: IncidentSummary[] = []): string {
  const o = cascadeOutcome(list({ groups, records }), NOW);
  if (o.kind !== "tab") throw new Error(`expected a tab, got ${JSON.stringify(o)}`);
  return o.markdown;
}

const bullet = (m: IncidentCascadeMember, records: IncidentSummary[] = []): string =>
  tab([group({ members: [m] })], records)
    .split("\n")
    .find((l) => l.startsWith("- ")) ?? "";

const why = (reason: IncidentCascadeReason, role = "downstream"): string | undefined =>
  tab([group({ members: [member({ role, reason })] })])
    .split("\n")
    .find((l) => l.startsWith("  "))
    ?.trim();

describe("cascadeOutcome: messages", () => {
  it.each([
    ["no incident source", list({ status: "no_data" }), NO_DATA_ROW],
    ["a Gateway that sends no groups", list(), CASCADE_UNSUPPORTED],
    ["groups it could not read", list({ groups: null }), CASCADE_UNREAD],
    ["no group", list({ groups: [] }), CASCADE_NONE],
  ])("%s", (_name, r, text) => {
    expect(cascadeOutcome(r, NOW)).toEqual({ kind: "message", text });
  });
});

describe("cascadeOutcome: a group", () => {
  it("names its root, its incidents and how it was ranked", () => {
    const md = tab([
      group({
        members: [
          member(),
          member({
            recordId: "inc_b",
            role: "downstream",
            title: "Web down",
            service: "web",
            reason: { kind: "declared_dependency", path: ["web", "pay"] },
          }),
        ],
      }),
    ]);
    expect(md).toContain("evidence, not a cause");
    expect(md).toContain("## Group 1: Pay \\*5xx\\*");
    expect(md).toContain("Ranked by declared dependencies");
    expect(md).toContain("- **Root candidate** · Pay \\*5xx\\* · pay · sentry · opened 1h ago");
    expect(md).toContain("- Downstream · Web down · web · sentry · opened");
    expect(md).toContain("· `inc_b`\\\n  Why: web depends on pay.");
  });

  it("no declared dependency, an unknown relation, a search that stopped early", () => {
    expect(tab([group({ relation: "none" })])).toContain("No dependency is declared");
    const later = tab([group({ relation: "later" })]);
    expect(later).not.toMatch(/ranked by/i);
    expect(later).not.toContain("stopped early");
    expect(tab([group({ reachCapped: true })])).toContain("stopped early");
  });

  it("a root with no title anywhere has a bare heading", () => {
    const { title: _title, ...untitled } = member();
    expect(tab([group({ members: [untitled] })])).toMatch(/^## Group 1$/m);
    expect(tab([group({ root: "gone" })])).toMatch(/^## Group 1$/m);
  });

  it("at most 50 groups and 50 incidents each, the rest counted", () => {
    const md = tab(Array.from({ length: 51 }, () => group()));
    expect(md.match(/^## Group /gm)).toHaveLength(50);
    expect(md).toContain("+1 more group\n");
    const big = tab([group({ members: Array.from({ length: 52 }, () => member()) })]);
    expect(big.match(/^- /gm)).toHaveLength(50);
    expect(big).toContain("+2 more incidents");
  });
});

describe("cascadeOutcome: an incident's line", () => {
  const bare: IncidentCascadeMember = {
    recordId: "inc_a",
    role: "root",
    reason: { kind: "time_only", minutesAfterRoot: 0 },
  };

  it("what the member leaves out comes from the same read's record", () => {
    expect(bullet(bare, [summary("inc_a")])).toContain(
      "- **Root candidate** · title of inc\\_a · pay · pagerduty · opened 1h ago",
    );
  });

  it("with no record either, only the role and the id", () => {
    expect(bullet(bare)).toBe("- **Root candidate** · `inc_a`\\");
    expect(bullet(bare, [summary("inc_a", { openedAtMs: null })])).not.toContain("opened");
    expect(bullet(member({ openedAtMs: 9e15 }))).not.toContain("opened");
  });

  it("a null service reads no service, and is not replaced by the record's", () => {
    expect(bullet(member({ service: null }), [summary("inc_a")])).toContain("· no service ·");
    expect(bullet(bare, [summary("inc_a", { service: null })])).toContain("· no service ·");
  });

  it("an unknown role is text after fixed words; a blank one is not shown", () => {
    expect(bullet(member({ role: "~~~" }))).toContain("- Role: ~~~ ·");
    expect(bullet(member({ role: "\n" }))).toContain("- In this group ·");
  });

  it("Gateway text is one escaped line with addresses replaced", () => {
    const line = bullet(
      member({ title: "[x](http://e) dana@example.com\n# h", recordId: "inc\n`x`" }),
    );
    expect(line).toContain("\\[x\\](http://e) (an address) \\# h");
    expect(line).not.toContain("dana@example.com");
    expect(line).toContain("inc `x`");
    expect(bullet(member({ title: "x".repeat(500) }))).toContain(`${"x".repeat(200)}…`);
    expect(bullet(member({ recordId: "\u200b" }))).toMatch(/opened [^·]+$/);
  });
});

describe("cascadeOutcome: why an incident is ranked", () => {
  const names = (n: number): string[] => Array.from({ length: n }, (_, i) => `s${i}`);

  it.each<[string, IncidentCascadeReason, string]>([
    [
      "one dependent",
      { kind: "declared_dependency", dependents: 1 },
      "1 other incident here is on a service that depends on this one.",
    ],
    [
      "several dependents",
      { kind: "declared_dependency", dependents: 3 },
      "3 other incidents here are on services that depend on this one.",
    ],
    [
      "a longer path",
      { kind: "declared_dependency", path: names(3) },
      "s0 → s1 → s2, each depending on the next.",
    ],
    [
      "a path over ten keeps its end",
      { kind: "declared_dependency", path: names(12) },
      "s0 → s1 → s2 → s3 → s4 → s5 → s6 → s7 → … (3 more) … → s11, each depending on the next.",
    ],
    [
      "a shared deployment",
      { kind: "shared_deployment", deploymentId: "dep_1" },
      "it shares the deployment `dep_1` with another incident here.",
    ],
    [
      "opened later",
      { kind: "time_only", minutesAfterRoot: 4 },
      "it opened 4 minutes after the root candidate; no declared dependency or shared deployment ranks it.",
    ],
    [
      "opened earlier",
      { kind: "time_only", minutesAfterRoot: -1 },
      "it opened 1 minute before the root candidate; no declared dependency or shared deployment ranks it.",
    ],
    [
      "opened together",
      { kind: "time_only", minutesAfterRoot: 0 },
      "it opened within a minute of the root candidate; no declared dependency or shared deployment ranks it.",
    ],
    ["an unknown kind", { kind: "later_*" }, "the Gateway's reason is later\\_\\*."],
    ["no field", { kind: "time_only" }, "the Gateway's reason is time\\_only."],
    [
      "no dependents",
      { kind: "declared_dependency", dependents: 0 },
      "the Gateway's reason is declared\\_dependency.",
    ],
    [
      "a path with one name left",
      { kind: "declared_dependency", path: ["web", "\n"] },
      "the Gateway's reason is declared\\_dependency.",
    ],
    [
      "a blank deployment",
      { kind: "shared_deployment", deploymentId: " " },
      "the Gateway's reason is shared\\_deployment.",
    ],
  ])("%s", (_name, reason, text) => {
    expect(why(reason)).toBe(`Why: ${text}`);
  });

  it("the root of a group ranked by time alone", () => {
    expect(why({ kind: "time_only", minutesAfterRoot: 0 }, "root")).toBe(
      "Why: it opened first; no declared dependency or shared deployment ranks it.",
    );
  });

  it("a blank kind says nothing", () => {
    expect(why({ kind: " " })).toBeUndefined();
  });
});
