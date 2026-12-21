import { JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { AGENT_CHOICE_CAVEAT, agentChoices } from "../../src/compare/picks.js";
import { compareTitle, renderCompare, replyText } from "../../src/compare/render.js";
import type { FanOutResult } from "../../src/egress/gated-client.js";

const { items } = agentChoices([
  { id: "a", label: "Agent *A*" },
  { id: "b" },
  { id: "c" },
  { id: "d" },
]);
const SECRET = "gateway-secret-text";

describe("compareTitle", () => {
  it("from the question, with a fallback", () => {
    expect(compareTitle("Why is the build slow?")).toBe("Compare — Why is the build slow.md");
    expect(compareTitle("???")).toBe("Compare agents.md");
  });
});

describe("renderCompare", () => {
  const results: FanOutResult[] = [
    { agent: undefined, ok: true, value: { reply: "```\n## Fake heading\nsecond" }, ms: 1200 },
    {
      agent: "a",
      ok: false,
      error: new Error(`IPC request timed out after 120000ms: agent.invoke ${SECRET}`),
      ms: 120000,
    },
    { agent: "b", ok: false, error: new JsonRpcError(SECRET, -32000, undefined), ms: 30 },
    { agent: "c", ok: true, value: { reply: "  " }, ms: 10 },
  ];
  const out = renderCompare("q ```", items.slice(0, 4), results);

  it("every outcome, in order, with headings escaped", () => {
    const at = (s: string) => out.indexOf(s);
    expect(at("## Default agent")).toBeLessThan(at(String.raw`## Agent \*A\*`));
    expect(out).toContain("timed out");
    expect(out).toContain("No reply.");
    expect(out).not.toContain(SECRET);
    expect(out).toContain("1.2 s");
  });

  it("says, before the answers, that the agent choice may not be applied", () => {
    expect(out.indexOf(AGENT_CHOICE_CAVEAT)).toBeGreaterThan(-1);
    expect(out.indexOf(AGENT_CHOICE_CAVEAT)).toBeLessThan(out.indexOf("## Default agent"));
  });

  it("a reply cannot leave its fence", () => {
    expect(out).toContain("````\n```\n## Fake heading\nsecond\n````");
  });

  it("a long reply is cut", () => {
    const long = renderCompare("q", items.slice(0, 2), [
      { agent: undefined, ok: true, value: { reply: "x".repeat(30_000) }, ms: 1 },
      { agent: "a", ok: true, value: { reply: "y" }, ms: 1 },
    ]);
    expect(long.length).toBeLessThan(21_500);
  });
});

describe("an unreadable answer", () => {
  it("says the answer could not be read, not that it never arrived", async () => {
    const { IpcResponseError } = await import("@nimbus-dev/client");
    const err = Object.create(IpcResponseError.prototype) as Error;
    Object.defineProperty(err, "message", { value: "Invalid agent.invoke response" });
    const out = renderCompare("q", items.slice(0, 2), [
      { agent: undefined, ok: false, error: err, ms: 1 },
      { agent: "a", ok: true, value: { reply: "y" }, ms: 1 },
    ]);
    expect(out).toContain("could not be read");
    expect(out).not.toContain("did not reach");
  });
});

describe("replyText", () => {
  it("only a non-blank reply of an ok result", () => {
    expect(replyText({ agent: "a", ok: true, value: { reply: " hi " }, ms: 1 })).toBe("hi");
    expect(replyText({ agent: "a", ok: true, value: {}, ms: 1 })).toBeUndefined();
    expect(replyText({ agent: "a", ok: false, error: new Error("x"), ms: 1 })).toBeUndefined();
  });
});
