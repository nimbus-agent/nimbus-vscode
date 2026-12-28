import type { FlagDetail, FlagView } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import { createFlagHover, renderFlag, widenWord } from "../../src/flags/flag-hover.js";
import { flag } from "./flags-fixtures.js";
import { spyLogger } from "./helpers/fake-loggers.js";

const log = spyLogger();
const NOW = Date.UTC(2026, 11, 14);
const DAY = 86_400_000;
const safeUrl = (u: string): string | undefined => (u.startsWith("https://") ? u : undefined);

describe("widenWord", () => {
  it("widens over identifier characters plus - . :", () => {
    const line = "if (flag('new-checkout')) {";
    expect(widenWord(line, 14)).toEqual({ word: "new-checkout", start: 10, end: 22 });
  });
  it("keeps provider:key together and trims edge punctuation", () => {
    expect(widenWord("see launchdarkly:new-checkout.", 8)?.word).toBe("launchdarkly:new-checkout");
  });
  it("returns undefined off a word", () => {
    expect(widenWord("a  b", 2)).toBeUndefined();
    expect(widenWord("abc", 9)).toBeUndefined();
  });
});

function setup(opts: {
  views?: Record<string, FlagView[]>;
  detail?: FlagDetail | null;
  enabled?: boolean;
  services?: string[];
}) {
  const map = new Map<string, FlagView[]>(Object.entries(opts.views ?? {}));
  const forServices = vi.fn(() => Promise.resolve(map as ReadonlyMap<string, readonly FlagView[]>));
  const show = vi.fn(() => Promise.resolve({ flag: opts.detail ?? null }));
  const servicesFor = vi.fn(() => Promise.resolve(opts.services ?? ["pay"]));
  const hover = createFlagHover({
    enabled: () => opts.enabled ?? true,
    servicesFor,
    flags: { forServices },
    show,
    safeUrl,
    settle: () => Promise.resolve(),
    now: () => NOW,
    log,
  });
  const ask = (lineText: string, character: number, token = { isCancellationRequested: false }) =>
    hover.provide({ absPath: "/r/a.ts", lineText, character, docKey: "d", token });
  return { ask, forServices, show, servicesFor };
}

describe("flag hover", () => {
  it("a miss returns undefined and never calls flagsShow", async () => {
    const s = setup({ views: { other: [flag("other")] } });
    expect(await s.ask("const x = 1;", 7)).toBeUndefined();
    expect(s.show).not.toHaveBeenCalled();
  });

  it("one match shows via <provider>:<key> and renders detail", async () => {
    const v = flag("new-checkout", "launchdarkly", {
      title: "New checkout",
      verdict: "stale",
      rules: ["on-everywhere-unchanged"],
      environments: ["prod", "staging"],
      updatedAt: NOW - 3 * DAY,
      url: "https://ld.example/f",
    });
    const detail: FlagDetail = { ...v, envStates: { prod: true, staging: "off" } };
    const s = setup({ views: { "new-checkout": [v] }, detail });
    const out = await s.ask("flag('new-checkout')", 10);
    expect(s.show).toHaveBeenCalledWith("launchdarkly:new-checkout");
    expect(out).toContain("New checkout");
    expect(out).toContain("stale");
    expect(out).toContain("on-everywhere-unchanged");
    expect(out).toContain("prod: on");
    expect(out).toContain("staging: off");
    expect(out).toContain("3 days ago");
    expect(out).toContain("[Open in launchdarkly](https://ld.example/f)");
  });

  it("falls back to the list view when flagsShow finds nothing or throws", async () => {
    const v = flag("k", "launchdarkly", { title: "Kay" });
    const s = setup({ views: { k: [v] }, detail: null });
    expect(await s.ask("k", 0)).toContain("Kay");
    s.show.mockRejectedValueOnce(new Error("x"));
    expect(await s.ask("k", 0)).toContain("Kay");
  });

  it("matches only the segment under the cursor", async () => {
    const s = setup({
      views: { enabled: [flag("enabled", "launchdarkly", { title: "Enabled" })] },
    });
    expect(await s.ask("config.enabled", 2)).toBeUndefined();
    expect(s.show).not.toHaveBeenCalled();
    expect(await s.ask("config.enabled", 9)).toContain("Enabled");
  });

  it("a provider:key word still matches whole", async () => {
    const s = setup({
      views: { "launchdarkly:k": [flag("launchdarkly:k", "launchdarkly", { title: "Whole" })] },
    });
    expect(await s.ask("launchdarkly:k", 3)).toContain("Whole");
  });

  it("two matches render both with no flagsShow", async () => {
    const s = setup({
      views: {
        k: [flag("k", "launchdarkly", { title: "One" }), flag("k", "unleash", { title: "Two" })],
      },
    });
    const out = await s.ask("k", 0);
    expect(out).toContain("One");
    expect(out).toContain("Two");
    expect(s.show).not.toHaveBeenCalled();
  });

  it("escapes a hostile title", () => {
    const v = flag("k", "launchdarkly", { title: "[x](command:nimbus.evil)" });
    const out = renderFlag(v, undefined, NOW, safeUrl);
    expect(out).not.toContain("[x](command");
    expect(out).toContain("\\[x\\]");
  });

  it("omits a nested envStates", () => {
    const v = flag("k", "launchdarkly", { environments: ["prod"] });
    const out = renderFlag(v, { ...v, envStates: { prod: { on: true } } }, NOW, safeUrl);
    expect(out).toContain("prod");
    expect(out).not.toContain("prod: on");
  });

  it("drops an unsafe url", () => {
    const v = flag("k", "launchdarkly", { url: "javascript:alert(1)" });
    expect(renderFlag(v, undefined, NOW, safeUrl)).not.toContain("javascript");
  });

  it("does no work when the setting is off", async () => {
    const s = setup({ views: { k: [flag("k")] }, enabled: false });
    expect(await s.ask("k", 0)).toBeUndefined();
    expect(s.servicesFor).not.toHaveBeenCalled();
    expect(s.forServices).not.toHaveBeenCalled();
  });

  it("a repo with no declared service makes no flagsList call", async () => {
    const s = setup({ views: { k: [flag("k")] }, services: [] });
    expect(await s.ask("k", 0)).toBeUndefined();
    expect(s.servicesFor).toHaveBeenCalledTimes(1);
    expect(s.forServices).not.toHaveBeenCalled();
  });

  it("a cancelled token yields nothing", async () => {
    const s = setup({ views: { k: [flag("k")] } });
    expect(await s.ask("k", 0, { isCancellationRequested: true })).toBeUndefined();
    expect(s.servicesFor).not.toHaveBeenCalled();
  });

  it("an error anywhere yields no hover", async () => {
    const s = setup({ views: { k: [flag("k")] } });
    s.servicesFor.mockRejectedValueOnce(new Error("boom"));
    expect(await s.ask("k", 0)).toBeUndefined();
  });
});
describe("the flag's link", () => {
  it("holds together when the address has a parenthesis", () => {
    const v = flag("k", "launchdarkly", { url: "https://ld.example/f(a" });
    expect(renderFlag(v, undefined, NOW, safeUrl)).toContain(
      "[Open in launchdarkly](https://ld.example/f%28a)",
    );
  });
  it("is left out when there is no address", () => {
    expect(renderFlag(flag("k"), undefined, NOW, safeUrl)).not.toContain("Open in");
  });
});
