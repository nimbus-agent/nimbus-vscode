import type { TribalCluster, TribalListParams } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { TRIBAL_METHOD, TRIBAL_OFF, type TribalClientLike } from "../../src/tribal/client.js";
import { createTribalCommands } from "../../src/tribal/commands.js";
import { renderTribal, tribalTitle } from "../../src/tribal/render.js";
import { fakeUi } from "./memory-tribal-fake-ui.js";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const QUESTION = "how do we rotate the secret key?";
const LIST: TribalCluster[] = [
  {
    clusterId: "c1",
    representativeQuestion: QUESTION,
    occurrenceCount: 3,
    firstSeen: NOW - 10,
    lastSeen: NOW - 1,
    status: "captured",
    channelId: "C1",
    platform: "slack",
    suggestedAt: null,
    cooldownUntil: null,
    capturedPageRef: null,
  },
];
const methodNotFound = () => Object.assign(new Error("Method not found"), { code: -32601 });

function setup(
  o: {
    picks?: string[];
    answers?: Array<TribalCluster[] | Error | (() => Promise<TribalCluster[]>)>;
    buttons?: string[];
  } = {},
) {
  const f = fakeUi({ picks: o.picks ?? ["All"], ...(o.buttons ? { buttons: o.buttons } : {}) });
  const answers = [...(o.answers ?? [LIST])];
  const calls: unknown[] = [];
  let client: TribalClientLike | undefined = {
    tribalList: async (p?: TribalListParams) => {
      calls.push(p);
      const a = answers.shift() ?? LIST;
      if (a instanceof Error) throw a;
      if (typeof a === "function") return a();
      return a;
    },
  };
  const latch = createUnsupportedLatch();
  const cmds = createTribalCommands({ ...f.ui, client: () => client, latch });
  return { ...f, calls, latch, cmds, setClient: (c: TribalClientLike | undefined) => (client = c) };
}

describe("show repeated questions", () => {
  it("All sends {} and opens the tab", async () => {
    const t = setup();
    await t.cmds.show();
    expect(t.pickItems[0]).toEqual(["All", "Pending", "Suggested", "Captured", "Dismissed"]);
    expect(t.calls).toEqual([{}]);
    expect(t.opened).toEqual([[tribalTitle(), renderTribal(LIST, false, NOW, t.ui.safeUrl)]]);
  });

  it("a status filters", async () => {
    const t = setup({ picks: ["Captured"] });
    await t.cmds.show();
    expect(t.calls).toEqual([{ status: "captured" }]);
    expect(t.opened[0]?.[0]).toBe(tribalTitle("captured"));
    expect(t.opened[0]?.[1]).toBe(renderTribal(LIST, true, NOW, t.ui.safeUrl));
  });

  it("a cancelled pick sends nothing", async () => {
    const t = setup({ picks: [] });
    await t.cmds.show();
    expect(t.calls).toEqual([]);
  });

  it("off: information, latched, and the next run shows no pick", async () => {
    const t = setup({ answers: [methodNotFound()] });
    await t.cmds.show();
    expect(t.messages[0]).toEqual(["info", TRIBAL_OFF, []]);
    expect(t.latch.get(TRIBAL_METHOD)).toBe(TRIBAL_OFF);
    await t.cmds.show();
    expect(t.pickItems).toHaveLength(1);
    expect(t.calls).toHaveLength(1);
    expect(t.messages[1]).toEqual(["info", TRIBAL_OFF, []]);
  });

  it("not connected says so before any pick", async () => {
    const t = setup();
    t.setClient(undefined);
    await t.cmds.show();
    expect(t.pickItems).toEqual([]);
    expect(t.messages[0]?.[0]).toBe("info");
  });

  it("a -32601 from a replaced client latches nothing", async () => {
    const t = setup({
      answers: [
        async () => {
          t.setClient({ tribalList: async () => LIST });
          throw methodNotFound();
        },
      ],
    });
    await t.cmds.show();
    expect(t.latch.get(TRIBAL_METHOD)).toBeUndefined();
  });

  it("another failure offers Retry, and nothing of a question is logged", async () => {
    const t = setup({ answers: [new Error(`boom ${QUESTION}`)], buttons: ["Retry"] });
    await t.cmds.show();
    expect(t.calls).toHaveLength(2);
    expect(t.opened).toHaveLength(1);
    expect(t.logs.join("\n")).not.toContain("rotate");
    expect(t.logs.join("\n")).not.toContain("boom");
  });
});
