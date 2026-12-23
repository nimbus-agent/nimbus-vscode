import { JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { agentChoices } from "../../src/compare/picks.js";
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

describe("which agent answered", () => {
  type Reply = { id?: string; choice?: unknown; reply?: string; fail?: true };
  const NO_REPORT = "The Gateway did not say which agent answered.";
  const SAME = "were answered by the same agent";

  function render(agents: { id: string; label?: string }[], replies: Reply[]): string {
    const all = agentChoices(agents).items;
    const chosen = replies.map((r) => {
      const found = all.find((c) => c.agent === r.id);
      if (found === undefined) throw new Error(`no choice for ${r.id}`);
      return found;
    });
    const results = replies.map((r): FanOutResult => {
      if (r.fail) return { agent: r.id, ok: false, error: new Error("x"), ms: 1 };
      const value = { reply: r.reply ?? "text", agentChoice: r.choice };
      return { agent: r.id, ok: true, value, ms: 1 };
    });
    return renderCompare("q", chosen, results);
  }
  const known = (answeredBy: string) => ({ requested: answeredBy, answeredBy, known: true });
  const unknown = { requested: "x", answeredBy: "nimbus", known: false };

  it("names a known agent, and the default behind an unknown name", () => {
    const out = render(
      [{ id: "devops" }, { id: "oncall" }],
      [
        { id: "devops", choice: known("devops") },
        { id: "oncall", choice: unknown },
      ],
    );
    expect(out).toContain("*Answered by the `devops` agent.*");
    expect(out).toContain(
      "*The Gateway has no agent named `oncall`, so its default agent (`nimbus`) answered.*",
    );
    expect(out).not.toContain(NO_REPORT);
    expect(out).not.toContain(SAME);
  });

  it("says so when the Gateway reports nothing, and claims no match", () => {
    const out = render([{ id: "a" }, { id: "b" }], [{}, { id: "a" }, { id: "b" }]);
    expect(out.split(NO_REPORT)).toHaveLength(3); // a and b, not the default
    expect(out).toContain("Before 12.12.0 it ignored the choice");
    expect(out).not.toContain(SAME);
  });

  it.each([
    null,
    "devops",
    { answeredBy: "devops" },
    { answeredBy: 1, known: true },
    { answeredBy: "devops", known: "yes" },
    { answeredBy: "`x` [y](z)", known: true },
    { answeredBy: "a\n# b", known: true },
  ])("treats a malformed report %j as none", (choice) => {
    const out = render([{ id: "devops" }], [{ id: "devops", choice }]);
    expect(out).toContain(NO_REPORT);
    expect(out).not.toContain("Answered by");
    expect(out).not.toContain("# b");
  });

  it("credits no agent with a failure or an empty reply", () => {
    const out = render(
      [{ id: "devops" }, { id: "research" }],
      [
        { id: "devops", choice: known("devops"), reply: " " },
        { id: "research", fail: true },
      ],
    );
    expect(out).toContain("No reply.");
    expect(out).not.toContain("Answered by");
    expect(out).not.toContain(NO_REPORT);
  });

  it("matches the default agent with an unknown name, above the answers", () => {
    const out = render(
      [{ id: "oncall", label: "On *call*" }],
      [{}, { id: "oncall", choice: unknown }],
    );
    expect(out).toContain(
      "(oncall) were answered by the same agent (`nimbus`), so they may differ only by chance.",
    );
    expect(out).toContain(String.raw`On \*call\*`);
    expect(out.indexOf(SAME)).toBeLessThan(out.indexOf("## Default agent"));
  });

  it("matches the default agent with nimbus by name", () => {
    const out = render([{ id: "nimbus" }], [{}, { id: "nimbus", choice: known("nimbus") }]);
    expect(out).toContain(SAME);
  });

  it("takes the default's name from an unknown name's report when there is one", () => {
    const out = render(
      [{ id: "nimbus" }, { id: "x" }],
      [
        {},
        { id: "nimbus", choice: known("nimbus") },
        { id: "x", choice: { answeredBy: "other", known: false } },
      ],
    );
    expect(out.split(SAME)).toHaveLength(2);
    expect(out).toContain("same agent (`other`)");
  });

  it("gives each group its own sentence, and tells equal labels apart by id", () => {
    const out = render(
      [{ id: "devops", label: "Ops" }, { id: "DevOps", label: "Ops" }, { id: "oncall" }],
      [
        {},
        { id: "devops", choice: known("devops") },
        { id: "DevOps", choice: known("devops") },
        { id: "oncall", choice: unknown },
      ],
    );
    expect(out.split(SAME)).toHaveLength(3);
    expect(out).toContain("same agent (`devops`)");
    expect(out).toContain("same agent (`nimbus`)");
    expect(out).toContain("Ops (devops) and Ops (DevOps) were");
  });

  it("leaves a failed default answer out of a group", () => {
    const out = render([{ id: "oncall" }], [{ fail: true }, { id: "oncall", choice: unknown }]);
    expect(out).not.toContain(SAME);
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
