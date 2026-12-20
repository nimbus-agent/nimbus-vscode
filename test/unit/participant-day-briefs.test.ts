import { describe, expect, it } from "vitest";
import { excellenceMeta, excellenceWindowItems } from "../../src/briefs/excellence-input.js";
import { oncallMeta } from "../../src/briefs/oncall-input.js";
import { standupMeta, standupWindowItems } from "../../src/briefs/self-window.js";
import {
  EXCELLENCE_USAGE,
  ONCALL_USAGE,
  parseExcellence,
  parseOncall,
  parseStandup,
  STANDUP_USAGE,
} from "../../src/chat-participant/day-briefs.js";

function ok<T>(r: { ok: true; params: T } | { ok: false; usage: string }): T {
  if (!r.ok) throw new Error(`expected ok, got usage: ${r.usage}`);
  return r.params;
}

describe("parseOncall", () => {
  it("an empty ask is about you", () => {
    const r = parseOncall("  ");
    expect(r).toEqual({ ok: true, params: {}, meta: oncallMeta({ kind: "me" }) });
  });

  it("a bare word and the service keyword name a service", () => {
    expect(ok(parseOncall("pay"))).toEqual({ service: "pay" });
    expect(ok(parseOncall("service pay"))).toEqual({ service: "pay" });
    const r = parseOncall("service pay");
    expect(r.ok && r.meta).toEqual(oncallMeta({ kind: "service", service: "pay" }));
  });

  it("the incident keyword takes the index item id", () => {
    const r = parseOncall("incident pagerduty:Q1");
    expect(r).toEqual({
      ok: true,
      params: { incidentId: "pagerduty:Q1" },
      meta: oncallMeta({ kind: "incident", incidentId: "pagerduty:Q1" }),
    });
    expect(ok(parseOncall(`incident ${"x".repeat(256)}`))).toEqual({ incidentId: "x".repeat(256) });
  });

  it.each([
    "incident",
    "service",
    "incident a b",
    "service a b",
    "a b",
    "a".repeat(65),
    `incident ${"x".repeat(257)}`,
    "incident pagerduty:Q1\nmore",
    "pay\u0007",
    "pay\u200b",
  ])("%j is usage, echoing nothing", (arg) => {
    const r = parseOncall(arg);
    expect(r).toEqual({ ok: false, usage: ONCALL_USAGE });
  });
});

describe("parseStandup", () => {
  const items = standupWindowItems();
  const item = (ms: number | undefined) => items.find((i) => i.params.sinceMs === ms);

  it("an empty ask and 24h are the Gateway's default", () => {
    for (const a of ["", "24h", "24H"]) {
      const r = parseStandup(a);
      expect(r).toEqual({
        ok: true,
        params: {},
        meta: standupMeta(item(undefined) ?? items[1] ?? ({} as never)),
      });
    }
  });

  it("3d and 7d are the palette's windows", () => {
    expect(ok(parseStandup("3d"))).toEqual({ sinceMs: 259_200_000 });
    expect(ok(parseStandup("3D"))).toEqual({ sinceMs: 259_200_000 });
    expect(ok(parseStandup("7d"))).toEqual({ sinceMs: 604_800_000 });
    const r = parseStandup("7d");
    expect(r.ok && r.meta.inputs).toEqual(["window: last 7 days"]);
  });

  it.each(["2d", "7d 3d", "yesterday", "7d\n"])("%j is usage", (arg) => {
    expect(parseStandup(arg)).toEqual({ ok: false, usage: STANDUP_USAGE });
  });
});

describe("parseExcellence", () => {
  const win = (d: number | undefined) => {
    const w = excellenceWindowItems().find((i) => i.windowDays === d);
    if (w === undefined) throw new Error("no window");
    return w;
  };

  it("an empty ask is every declared service over the default window", () => {
    expect(parseExcellence("")).toEqual({
      ok: true,
      params: {},
      meta: excellenceMeta({ kind: "all" }, win(undefined)),
    });
  });

  it("a window alone is all services over it", () => {
    expect(ok(parseExcellence("30d"))).toEqual({});
    expect(ok(parseExcellence("7d"))).toEqual({ windowDays: 7 });
    const r = parseExcellence("90D");
    expect(r).toEqual({
      ok: true,
      params: { windowDays: 90 },
      meta: excellenceMeta({ kind: "all" }, win(90)),
    });
  });

  it("a service, with or without a window", () => {
    expect(ok(parseExcellence("service pay"))).toEqual({ service: "pay" });
    const r = parseExcellence("service pay 90d");
    expect(r).toEqual({
      ok: true,
      params: { service: "pay", windowDays: 90 },
      meta: excellenceMeta({ kind: "service", service: "pay" }, win(90)),
    });
  });

  it("a team of several words, with or without a window", () => {
    expect(ok(parseExcellence("team Platform Core 30d"))).toEqual({ team: "Platform Core" });
    expect(ok(parseExcellence("team   Platform   Core"))).toEqual({ team: "Platform Core" });
    expect(ok(parseExcellence("team Core 7d"))).toEqual({ team: "Core", windowDays: 7 });
  });

  it("a window token that is the only value is the value", () => {
    expect(ok(parseExcellence("team 30d"))).toEqual({ team: "30d" });
    expect(ok(parseExcellence("service 7d"))).toEqual({ service: "7d" });
  });

  it.each([
    "pay",
    "service",
    "team",
    "service a b",
    `service ${"a".repeat(65)}`,
    `team ${"a".repeat(257)}`,
    "team a@b.co",
    "team Platform\nCore",
    "service pay\u0000",
    "7d 30d",
  ])("%j is usage, echoing nothing", (arg) => {
    expect(parseExcellence(arg)).toEqual({ ok: false, usage: EXCELLENCE_USAGE });
  });

  it("a 256-character team is accepted", () => {
    expect(ok(parseExcellence(`team ${"a".repeat(256)}`))).toEqual({ team: "a".repeat(256) });
  });
});

// ---------------------------------------------------------------------------
// The runner.

import {
  AgentTimeoutError,
  type ExcellenceBrief,
  type OncallBrief,
  type StandupBrief,
} from "@nimbus-dev/client";
import { vi } from "vitest";
import {
  ONCALL_AGENT_UNSUPPORTED,
  ONCALL_TIMEOUT_MESSAGE,
} from "../../src/briefs/oncall-command.js";
import { renderExcellence } from "../../src/briefs/render-excellence.js";
import { renderOncall } from "../../src/briefs/render-oncall.js";
import { renderStandup } from "../../src/briefs/render-standup.js";
import {
  STANDUP_IDENTITY_UNRESOLVED,
  STANDUP_UNSUPPORTED,
} from "../../src/briefs/team-day-commands.js";
import { runDayBrief } from "../../src/chat-participant/day-briefs.js";
import type {
  CancellationLike,
  ChatResponseSink,
  ParticipantClientLike,
  ParticipantRequest,
} from "../../src/chat-participant/participant-types.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const safeUrl = (u: string): string | undefined => (u.startsWith("https://") ? u : undefined);

function rpcError(code: number, message: string, data?: unknown): Error {
  return Object.assign(new Error(message), { code, ...(data === undefined ? {} : { data }) });
}

function oncallBrief(): OncallBrief {
  return {
    agentVersion: 1,
    generatedAt: NOW,
    latencyMs: 5,
    gaps: [],
    kind: "oncall",
    query: { sinceMs: NOW - 86_400_000, nowMs: NOW },
    selection: "explicit",
    incident: {
      id: "item-1",
      title: "API 500s",
      url: "https://pd.example/i/1",
      status: "triggered",
      severity: "P1",
      urgency: "high",
      openedAtMs: NOW - 60_000,
      pagerdutyServiceId: null,
      assigneeEmails: [],
    },
    otherActiveIncidents: [],
    syncFreshness: { lastSyncMs: NOW, ageMs: 0, reason: null },
    onCallNow: null,
    binding: null,
    deployment: null,
    change: null,
    ciRun: null,
    messages: [],
    priorIncidents: [],
    counts: { messages: 0, priorIncidents: 0 },
    truncatedCount: 0,
  } as unknown as OncallBrief;
}

const standupBrief = {
  agentVersion: 1,
  generatedAt: NOW,
  latencyMs: 1,
  gaps: [{ detail: "Pass --person to choose who." }],
  kind: "standup",
} as unknown as StandupBrief;
const excellenceBrief = {
  agentVersion: 1,
  generatedAt: NOW,
  latencyMs: 1,
  gaps: [],
  kind: "excellence",
} as unknown as ExcellenceBrief;

function controllableCancel(): CancellationLike & { fire(): void; disposed: number } {
  let cancelled = false;
  const cbs: Array<() => void> = [];
  const self = {
    disposed: 0,
    get isCancelled() {
      return cancelled;
    },
    onCancelled(cb: () => void) {
      cbs.push(cb);
      return {
        dispose: () => {
          self.disposed++;
        },
      };
    },
    fire() {
      cancelled = true;
      for (const cb of cbs) cb();
    },
  };
  return self;
}

function sinkOf() {
  const md: string[] = [];
  const progress: string[] = [];
  const buttons: Array<{ title: string; command: string }> = [];
  const sink: ChatResponseSink = {
    markdown: (t) => md.push(t),
    progress: (t) => progress.push(t),
    citation: () => undefined,
    button: (title, command) => buttons.push({ title, command }),
  };
  return { sink, md, progress, buttons };
}

function harness(briefs: Partial<ParticipantClientLike["briefs"]> = {}) {
  const calls: unknown[] = [];
  const fail = (n: string) => async () => {
    throw new Error(`${n} not faked`);
  };
  const client = {
    briefs: {
      catchup: fail("catchup"),
      expert: fail("expert"),
      impact: fail("impact"),
      oncall: async (p: unknown) => {
        calls.push(["oncall", p]);
        return oncallBrief();
      },
      standup: async (p: unknown) => {
        calls.push(["standup", p]);
        return standupBrief;
      },
      excellence: async (p: unknown) => {
        calls.push(["excellence", p]);
        return excellenceBrief;
      },
      ...briefs,
    },
  } as unknown as ParticipantClientLike;
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  const latch = createUnsupportedLatch();
  const deps = { latch, now: () => NOW, safeUrl, log };
  const s = sinkOf();
  const run = (
    command: NonNullable<ParticipantRequest["command"]>,
    prompt: string,
    cancel: CancellationLike = controllableCancel(),
  ) => runDayBrief(client, { prompt, command, attachments: [] }, s.sink, deps, cancel);
  return { calls, log, latch, run, ...s };
}

describe("runDayBrief", () => {
  it("usage sends nothing", async () => {
    const h = harness();
    expect(await h.run("standup", "2d")).toBe(false);
    expect(h.md).toEqual([STANDUP_USAGE]);
    expect(h.calls).toEqual([]);
  });

  it("a latched method answers with its sentence and sends nothing", async () => {
    const h = harness();
    h.latch.set("agents.standup", STANDUP_UNSUPPORTED);
    expect(await h.run("standup", "")).toBe(false);
    expect(h.md).toEqual([STANDUP_UNSUPPORTED]);
    expect(h.calls).toEqual([]);
  });

  it("/oncall shows progress, then the rendered brief", async () => {
    const h = harness();
    expect(await h.run("oncall", "pay")).toBe(true);
    expect(h.calls).toEqual([["oncall", { service: "pay" }]]);
    expect(h.progress).toHaveLength(1);
    expect(h.md).toEqual([renderOncall(oncallBrief(), NOW, safeUrl)]);
  });

  it("/standup and /excellence render, and their withheld notes are logged", async () => {
    const h = harness();
    expect(await h.run("standup", "3d")).toBe(true);
    expect(await h.run("excellence", "service pay 7d")).toBe(true);
    const s = renderStandup(standupBrief, NOW, safeUrl);
    expect(h.md).toEqual([s.markdown, renderExcellence(excellenceBrief).markdown]);
    expect(h.calls).toEqual([
      ["standup", { sinceMs: 259_200_000 }],
      ["excellence", { service: "pay", windowDays: 7 }],
    ]);
    expect(s.redacted.length).toBeGreaterThan(0);
    expect(h.log.info).toHaveBeenCalledWith(expect.stringContaining("note withheld"));
  });

  it("a method the Gateway lacks is latched with the palette's sentence", async () => {
    const h = harness({
      oncall: async () => {
        throw rpcError(-32601, "Method not found");
      },
    });
    expect(await h.run("oncall", "")).toBe(true);
    expect(h.md).toEqual([ONCALL_AGENT_UNSUPPORTED]);
    expect(h.latch.get("agents.oncall")).toBe(ONCALL_AGENT_UNSUPPORTED);
  });

  it("an on-call refusal uses the editor's sentence, never the Gateway's", async () => {
    const h = harness({
      oncall: async () => {
        throw rpcError(-32000, "ERR_ONCALL_NO_ACTIVE_INCIDENT: pass --service", {
          code: "ERR_ONCALL_NO_ACTIVE_INCIDENT",
        });
      },
    });
    await h.run("oncall", "pay");
    expect(h.md).toHaveLength(1);
    expect(h.md[0]).toContain("pay");
    expect(h.md[0]).not.toContain("--service");
  });

  it("the standup identity refusal uses the palette's sentence", async () => {
    const h = harness({
      standup: async () => {
        throw rpcError(-32000, "ERR_STANDUP_IDENTITY_UNRESOLVED: set --person", {
          code: "ERR_STANDUP_IDENTITY_UNRESOLVED",
        });
      },
    });
    await h.run("standup", "");
    expect(h.md).toEqual([STANDUP_IDENTITY_UNRESOLVED]);
  });

  it("an undeclared service offers the palette's flow", async () => {
    const h = harness({
      excellence: async () => {
        throw rpcError(-32602, "service `pa*y` is not a declared service");
      },
    });
    await h.run("excellence", "service pa*y");
    expect(h.md).toHaveLength(1);
    expect(h.md[0]).toContain("pa\\*y");
    expect(h.md[0]).not.toContain("`pa*y`");
    expect(h.buttons).toEqual([
      { title: "How are our services doing?", command: "nimbus.brief.excellence" },
    ]);
  });

  it("any other invalid argument is a plain sentence, the Gateway's text logged", async () => {
    const h = harness({
      excellence: async () => {
        throw rpcError(-32602, "windowDays must be <= 90 (internal)");
      },
    });
    await h.run("excellence", "");
    expect(h.md).toEqual(["Nimbus could not use that argument."]);
    expect(h.log.info).toHaveBeenCalledWith(expect.stringContaining("windowDays must be"));
  });

  it("a timeout names its own brief", async () => {
    const t = () => async () => {
      throw new AgentTimeoutError("oncall" as never, "", 120_000);
    };
    const h = harness({ oncall: t(), standup: t(), excellence: t() });
    await h.run("oncall", "");
    await h.run("standup", "");
    await h.run("excellence", "");
    expect(h.md).toEqual([
      ONCALL_TIMEOUT_MESSAGE,
      "My standup did not answer within 2 minutes.",
      "How are our services doing? did not answer within 2 minutes.",
    ]);
  });

  it("any other failure is one clamped line", async () => {
    const h = harness({
      standup: async () => {
        throw new Error(`boom\nsecond line ${"x".repeat(200)}`);
      },
    });
    await h.run("standup", "");
    expect(h.md).toHaveLength(1);
    expect(h.md[0]).toMatch(/^Nimbus could not build that brief: boom second line x+…?$/);
    expect(h.md[0]?.length).toBeLessThan(140);
  });

  it("a turn already cancelled sends nothing and prints nothing", async () => {
    const h = harness();
    const c = controllableCancel();
    c.fire();
    expect(await h.run("oncall", "", c)).toBe(false);
    expect(h.calls).toEqual([]);
    expect(h.md).toEqual([]);
  });

  it("a turn cancelled while waiting prints nothing when the brief resolves late", async () => {
    let resolve: (b: OncallBrief) => void = () => undefined;
    const h = harness({ oncall: () => new Promise<OncallBrief>((r) => (resolve = r)) });
    const c = controllableCancel();
    const done = h.run("oncall", "", c);
    await Promise.resolve();
    c.fire();
    expect(await done).toBe(false);
    resolve(oncallBrief());
    await new Promise((r) => setTimeout(r, 0));
    expect(h.md).toEqual([]);
    expect(c.disposed).toBe(1);
  });

  it("a turn cancelled while waiting swallows a late rejection", async () => {
    let reject: (e: unknown) => void = () => undefined;
    const h = harness({ standup: () => new Promise<StandupBrief>((_r, j) => (reject = j)) });
    const c = controllableCancel();
    const done = h.run("standup", "", c);
    await Promise.resolve();
    c.fire();
    expect(await done).toBe(false);
    reject(new Error("late"));
    await new Promise((r) => setTimeout(r, 0));
    expect(h.md).toEqual([]);
  });
});

describe("runDayBrief: what chat shows, in order", () => {
  it("the undeclared sentence comes before its button", async () => {
    const order: string[] = [];
    const h = harness({
      excellence: async () => {
        throw rpcError(-32602, "service `pay` is not a declared service");
      },
    });
    const sink: ChatResponseSink = {
      markdown: () => order.push("markdown"),
      progress: () => order.push("progress"),
      citation: () => undefined,
      button: () => order.push("button"),
    };
    await runDayBrief(
      {
        briefs: {
          excellence: async () => {
            throw rpcError(-32602, "service `pay` is not a declared service");
          },
        },
      } as unknown as ParticipantClientLike,
      { prompt: "service pay", command: "excellence", attachments: [] },
      sink,
      { latch: h.latch, now: () => NOW, safeUrl, log: h.log },
      controllableCancel(),
    );
    expect(order).toEqual(["progress", "markdown", "button"]);
  });

  it("an unresolved identity points to the chat forms, not a picker", async () => {
    const h = harness({
      oncall: async () => {
        throw rpcError(-32000, "ERR_ONCALL_IDENTITY_UNRESOLVED: x", {
          code: "ERR_ONCALL_IDENTITY_UNRESOLVED",
        });
      },
    });
    await h.run("oncall", "");
    expect(h.md).toHaveLength(1);
    expect(h.md[0]).toContain("`/oncall <service>`");
    expect(h.md[0]).toContain("`/oncall incident <index item id>`");
    expect(h.md[0]).not.toContain("choose an incident");
  });
});
