import type {
  CostChangeContext,
  CostChangeDeploy,
  CostWhyCurrency,
  CostWhyEmpty,
  CostWhyReport,
} from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { safeExternalUrl } from "../../src/branch/safety.js";
import { costTitle, emptyCostMessage, renderCost } from "../../src/cost/render.js";

const cur = (o: Partial<CostWhyCurrency>): CostWhyCurrency => ({
  current: 0,
  previous: 0,
  change: 0,
  changePct: null,
  spikeDay: null,
  movers: [],
  moversTruncated: 0,
  ...o,
});

const ctx = (o: Partial<CostChangeContext> = {}): CostChangeContext => ({
  serviceId: "payment-service",
  configured: true,
  deploys: [],
  deploysTruncated: 0,
  flags: [],
  flagsTruncated: 0,
  owners: [],
  gaps: [],
  ...o,
});

const deploy = (o: Partial<CostChangeDeploy> = {}): CostChangeDeploy => ({
  sha: "4ec76675c08d1234",
  environment: "prod",
  startedAtMs: Date.UTC(2026, 11, 20, 17, 9),
  finishedAtMs: null,
  conclusion: "success",
  url: null,
  runId: "7412",
  nearSpike: false,
  pr: null,
  ...o,
});

function report(o: Partial<CostWhyReport> = {}): CostWhyReport {
  return {
    empty: false,
    target: { kind: "service", name: "payment-service" },
    range: { fromDay: "2026-12-07", toDay: "2026-12-20", label: "last 14 days" },
    previous: { fromDay: "2026-11-23", toDay: "2026-12-06", label: "the 14 days before" },
    byCurrency: {
      USD: cur({
        current: 3040,
        previous: 2520,
        change: 520,
        changePct: 20.6,
        spikeDay: "2026-12-19",
        movers: [
          {
            service: "payment-service",
            part: "Amazon Elastic Compute Cloud",
            provider: "aws",
            current: 2200,
            previous: 1680,
            change: 520,
          },
          { service: null, part: "EC2", provider: "aws", current: 210, previous: 210, change: 0 },
        ],
      }),
    },
    services: ["payment-service"],
    provisionalFrom: null,
    coverage: { USD: { current: 14, previous: 14, days: 14 } },
    unassigned: { USD: { current: 42, previous: 42 } },
    freshness: [],
    excludedSources: [],
    notes: [],
    context: [],
    attribution: [],
    ...o,
  };
}

const render = (r: CostWhyReport) => renderCost(r, safeExternalUrl);

describe("renderCost", () => {
  it("leads with the extension's own header, no H1", () => {
    const md = render(report());
    expect(md).not.toMatch(/^# /m);
    const first = md.split("\n")[0] ?? "";
    expect(first).toContain("Cost of service `payment-service`");
    expect(md).toContain("last 14 days (2026-12-07 to 2026-12-20)");
    expect(md).toContain("the 14 days before (2026-11-23 to 2026-12-06)");
    expect(md).toContain("Built from the local index, without a model.");
  });

  it("a product says it is a product", () => {
    expect(render(report({ target: { kind: "product", name: "checkout" } }))).toContain(
      "Cost of product `checkout`",
    );
  });

  it("per currency: the comparison, the spike day, the movers, unassigned", () => {
    const md = render(report());
    expect(md).toContain("USD: $3,040 now, $2,520 before — +$520 (+20.6%)");
    expect(md).toContain("Spike day: 2026-12-19");
    expect(md).toContain("| Service | Part | Provider | Now | Before | Change |");
    expect(md).toContain("| payment-service |");
    expect(md).toMatch(/\| — \| EC2 \| aws \|/);
    expect(md).toContain("Unassigned USD (in no product or service): $42.00 now, $42.00 before.");
  });

  it("largest currency first", () => {
    const md = render(
      report({
        byCurrency: {
          EUR: cur({ current: 10, previous: 10 }),
          USD: cur({ current: 900, previous: 900 }),
        },
      }),
    );
    expect(md.indexOf("USD:")).toBeLessThan(md.indexOf("EUR:"));
  });

  it("truncated movers", () => {
    const md = render(report({ byCurrency: { USD: cur({ current: 1, moversTruncated: 3 }) } }));
    expect(md).toContain("+3 more");
  });

  it("partial coverage is said; full coverage is not", () => {
    expect(render(report({ coverage: { USD: { current: 9, previous: 14, days: 14 } } }))).toContain(
      "lines on 9 of 14 days now, 14 of 14 before",
    );
    expect(render(report())).not.toContain("days now");
  });

  it("around the change: deploys, their pull requests, truncation, configured", () => {
    const md = render(
      report({
        context: [
          ctx({
            configured: false,
            deploys: [
              deploy({
                nearSpike: true,
                pr: {
                  repo: "acme/payments",
                  number: 412,
                  title: "Cap PSP retry backoff",
                  url: null,
                  author: "Dana Okafor",
                },
              }),
              deploy({
                pr: { repo: null, number: null, title: "Only a title", url: null, author: null },
              }),
            ],
            deploysTruncated: 2,
          }),
        ],
      }),
    );
    expect(md).toContain("near the spike");
    expect(md).toContain("acme/payments#412");
    expect(md).toContain("Cap PSP retry backoff");
    expect(md).toContain("Dana Okafor");
    expect(md).toContain("Only a title");
    expect(md).not.toContain("null#");
    expect(md).toContain("+2 more deploys");
    expect(md).toContain("not bound in nimbus.toml");
  });

  it("flags, their environments and truncation", () => {
    const md = render(
      report({
        context: [
          ctx({
            flags: [
              {
                service: "launchdarkly",
                key: "new-checkout",
                name: "New checkout",
                changedAtMs: Date.UTC(2026, 11, 19),
                environments: ["prod", "staging"],
              },
            ],
            flagsTruncated: 4,
          }),
        ],
      }),
    );
    expect(md).toContain("`new-checkout`");
    expect(md).toContain("has environments: prod, staging");
    expect(md).toContain("+4 more flags");
  });

  it("owners: an e-mail-shaped, blank or unresolved label is never shown, and hidden ones are counted", () => {
    const one = render(
      report({
        context: [
          ctx({
            owners: [
              { label: "Payments team", share: 0.6, resolved: true },
              { label: "dana@example.com", share: 0.4, resolved: true },
            ],
          }),
        ],
      }),
    );
    expect(one).toContain("Payments team (60%)");
    expect(one).toContain("someone (name not shown) (40%)");
    expect(one).not.toContain("example.com");
    const two = render(
      report({
        context: [
          ctx({
            owners: [
              { label: "dana@example.com", share: 0.5, resolved: true },
              { label: "Lee", share: 0.5, resolved: false },
            ],
          }),
        ],
      }),
    );
    expect(two).toContain("2 people (names not shown)");
    expect(two).not.toContain("Lee");
  });

  it("a pull request's e-mail-shaped author is not shown", () => {
    const md = render(
      report({
        context: [
          ctx({
            deploys: [
              deploy({
                pr: { repo: "a/b", number: 1, title: "T", url: null, author: "lee@example.com" },
              }),
            ],
          }),
        ],
      }),
    );
    expect(md).not.toContain("lee@example.com");
    expect(md).toContain("someone (name not shown)");
  });

  it("links only through safeExternalUrl, and Gateway text never becomes a link", () => {
    const md = render(
      report({
        context: [
          ctx({
            deploys: [
              deploy({ url: "https://ci.example/run/1" }),
              deploy({
                url: "javascript:alert(1)",
                pr: {
                  repo: "a/b",
                  number: 2,
                  title: "[x](http://evil)",
                  url: "https://example.com/pr/(2)",
                  author: null,
                },
              }),
            ],
          }),
        ],
      }),
    );
    expect(md).toContain("](https://ci.example/run/1)");
    expect(md).not.toContain("javascript:");
    expect(md).toContain("\\[x\\]");
    expect(md).not.toContain("[x](http://evil)");
    expect(md).toContain("](https://example.com/pr/%282%29)");
  });

  it("an attribution line naming a person by address is not shown", () => {
    const md = render(
      report({ attribution: ["ran by dana@example.com", "dbt model orders_daily"] }),
    );
    expect(md).toContain("a line naming a person is not shown");
    expect(md).not.toContain("dana@example.com");
    expect(md).toContain("dbt model orders\\_daily");
  });

  it("services the Gateway did not read", () => {
    const md = render(
      report({ services: ["a", "b", "c", "d", "e"], context: [ctx(), ctx(), ctx()] }),
    );
    expect(md).toContain("2 more services were not read");
  });

  it("freshness, gaps, unpriced usage, excluded sources and notes, escaped", () => {
    const md = render(
      report({
        provisionalFrom: "2026-12-18",
        freshness: [
          {
            source: "aws_cur",
            lastDay: "2026-12-20",
            provisionalFrom: "2026-12-18",
            gap: "could not read *bucket*",
            unpriced: [{ unit: "GB-hours", quantity: 12, lines: 3 }],
            rateHint: "set [cost.rates] in nimbus.toml",
          },
        ],
        excludedSources: [{ source: "gcp", provider: "gcp", reason: "not configured" }],
        notes: ["a note with `code`"],
        context: [ctx({ gaps: ["no ownership entry"] })],
      }),
    );
    expect(md).toContain("aws\\_cur");
    expect(md).toContain("data up to 2026-12-20");
    expect(md).toContain("provisional from 2026-12-18");
    expect(md).toContain("could not read \\*bucket\\*");
    expect(md).toContain("12 GB-hours on 3 lines");
    expect(md).toContain("set \\[cost.rates\\] in nimbus.toml");
    expect(md).toContain("gcp (gcp): not configured");
    expect(md).toContain("a note with \\`code\\`");
    expect(md).toContain("no ownership entry");
  });

  it("nothing priced in either period", () => {
    expect(render(report({ byCurrency: {} }))).toContain(
      "No line could be priced in either period.",
    );
  });
});

describe("renderCost with values the Gateway left out", () => {
  const around = (o: Partial<CostChangeContext>) => render(report({ context: [ctx(o)] }));
  const freshness = {
    source: "aws",
    lastDay: null,
    provisionalFrom: "2026-12-18",
    unpriced: [{ unit: "GB", quantity: 3, lines: 2 }],
    gap: "no export",
    rateHint: "set a rate",
  };

  it("says an unreadable start time is unknown and a run with no id is the run", () => {
    const md = around({
      deploys: [deploy({ startedAtMs: Number.NaN, runId: null, url: "https://x/r" })],
    });
    expect(md).toContain("- unknown time · prod · success");
    expect(md).toContain("[the run](https://x/r)");
  });

  it("writes a falling change without a plus sign", () => {
    const md = render(
      report({
        byCurrency: { USD: cur({ current: 1, previous: 2, change: -1, changePct: -50 }) },
      }),
    );
    expect(md).toContain("(-50.0%)");
    expect(md).not.toContain("+-");
  });

  it("takes a share above 1 as already a percentage", () => {
    const md = around({ owners: [{ label: "Ada", share: 62, resolved: true }] });
    expect(md).toContain("Owners: Ada (62%)");
  });

  it("counts cut flags, and names no environment a flag does not have", () => {
    const md = around({
      flags: [
        {
          key: "new-pay",
          name: "New pay",
          service: "unleash",
          changedAtMs: Date.UTC(2026, 11, 20),
          environments: [],
        },
      ],
      flagsTruncated: 2,
    });
    expect(md).toContain("- +2 more flags");
    expect(md).not.toContain("has environments");
  });

  it("lists what a source could not give: no line, provisional, unpriced, its gap and hint", () => {
    const md = render(report({ freshness: [freshness] as never }));
    expect(md).toContain("- aws: no line in the period, provisional from 2026-12-18");
    expect(md).toContain("  - no export\n  - Not priced: 3 GB on 2 lines\n  - set a rate");
  });

  it("escapes a target kind it does not know", () => {
    const md = render(report({ target: { kind: "team*" as never, name: "x" } }));
    expect(md).toContain("Cost of team\\* `x`");
  });

  it("writes no section for a currency whose entry is missing", () => {
    const md = render(report({ byCurrency: { USD: undefined as never } }));
    expect(md).not.toContain("## USD");
  });
});

describe("costTitle and emptyCostMessage", () => {
  it("titles", () => {
    expect(costTitle("pay")).toBe("Cost — pay.md");
    expect(costTitle("")).toBe("Cost.md");
    expect(costTitle("a/b#c")).toBe("Cost — abc.md");
  });

  it("the empty message", () => {
    const empty: CostWhyEmpty = {
      empty: true,
      range: { fromDay: "2026-12-07", toDay: "2026-12-20", label: "last 14 days" },
      previous: { fromDay: "2026-11-23", toDay: "2026-12-06", label: "the 14 days before" },
      context: [],
    };
    expect(emptyCostMessage("pay", empty)).toBe(
      "Nimbus: no cost lines for pay in the last 14 days or the period before.",
    );
  });
});
