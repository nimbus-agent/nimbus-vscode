import type { FlagsListResult, FlagView } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { renderFlagList } from "../../src/flags/render-list.js";

const flag = (o: Partial<FlagView>): FlagView => ({
  id: "i",
  service: "launchdarkly",
  key: "k",
  title: "T",
  url: null,
  environments: [],
  updatedAt: null,
  verdict: "fresh",
  rules: [],
  ...o,
});
const result = (flags: FlagView[], extra: Partial<FlagsListResult> = {}): FlagsListResult => ({
  flags,
  matched: flags.length,
  report: { stale: 1, fresh: 1, unverifiable: 0, cannotJudge: {}, archived: 0, notApplicable: 0 },
  staleAfterDays: 90,
  ...extra,
});
const safe = (u: string): string | undefined => (u.startsWith("https://") ? u : undefined);

describe("renderFlagList", () => {
  it("shows the report counts and stale flags before the rest", () => {
    const md = renderFlagList(
      undefined,
      result([
        flag({ id: "a", key: "fresh-one" }),
        flag({ id: "b", key: "stale-one", verdict: "stale", rules: ["unleash-stale"] }),
      ]),
      safe,
    );
    expect(md).toContain("1 stale");
    expect(md.indexOf("stale-one")).toBeLessThan(md.indexOf("fresh-one"));
    expect(md).toContain("unleash-stale");
  });
  it("says only 500 of 900 are shown when truncated", () => {
    const flags = Array.from({ length: 500 }, (_, i) => flag({ id: `x${i}`, key: `k${i}` }));
    const md = renderFlagList(undefined, result(flags, { matched: 900 }), safe);
    expect(md).toContain("500 of 900");
    expect(md).toContain("provider");
  });
  it("escapes gateway strings and links only safe urls", () => {
    const md = renderFlagList(
      "svc",
      result([
        flag({ id: "a", key: "<b>k</b>", title: "[x](javascript:1)", url: "javascript:alert(1)" }),
        flag({ id: "b", key: "ok", title: "Ok", url: "https://e.test/f" }),
      ]),
      safe,
    );
    expect(md).not.toContain("<b>");
    expect(md).not.toMatch(/(^|[^\\])\]\(javascript/);
    expect(md).toContain("](https://e.test/f)");
  });
  it("shows the note verbatim but escaped", () => {
    const md = renderFlagList("svc", result([], { note: "no <flags> bound" }), safe);
    expect(md).not.toContain("<flags>");
    expect(md).toContain("no");
  });
});
describe("a flag's link in the list", () => {
  it("holds together when the address has a parenthesis", () => {
    const md = renderFlagList(undefined, result([flag({ url: "https://e.test/f(a" })]), safe);
    expect(md).toContain("- [k](https://e.test/f%28a) — launchdarkly");
  });
});
