import { describe, expect, test, vi } from "vitest";

import { createEgressGate, type EgressGateDeps } from "../../src/egress/gate.js";
import {
  type EgressMeta,
  type EgressPayload,
  egressTitle,
  renderFullEgress,
  summarizeEgress,
} from "../../src/egress/preflight.js";

interface Shown {
  message: string;
  modal: boolean;
  items: string[];
}

function harness(opts: { answers?: (string | undefined)[]; trusted?: boolean } = {}) {
  const shown: Shown[] = [];
  const answers = [...(opts.answers ?? [])];
  const isSkipped = vi.fn(() => true);
  const setSkipped = vi.fn(async () => {});
  const deps: EgressGateDeps = {
    window: {
      showWarningMessage: async (
        message: string,
        o?: { modal?: boolean; detail?: string },
        ...items: string[]
      ) => {
        shown.push({ message, modal: o?.modal === true, items });
        return answers.shift();
      },
    },
    openReadonly: async () => {},
    skips: { isSkipped, setSkipped, reset: async () => {} } as unknown as EgressGateDeps["skips"],
    isTrusted: () => opts.trusted !== false,
    roots: () => [],
    log: { error() {}, warn() {}, info() {}, debug() {} },
  };
  return { gate: createEgressGate(deps), shown, isSkipped, setSkipped };
}

const META: EgressMeta = {
  action: "Pre-mortem PROJ-1",
  files: [],
  omissions: [],
  effects: ["Posts a comment on PROJ-1."],
  title: "Pre-mortem PROJ-1? This writes on the Gateway.",
};

describe("premortem always prompts", () => {
  test("trusted: only Send and Show full text, even when a skip is stored", async () => {
    const h = harness({ answers: ["Send"] });
    expect(await h.gate.check("premortem", "p", META)).toBe("send");
    expect(h.shown[0]?.items).toEqual(["Send", "Show full text"]);
    expect(h.shown[0]?.modal).toBe(true);
    expect(h.setSkipped).not.toHaveBeenCalled();
    expect(h.isSkipped).not.toHaveBeenCalled();
  });

  test("untrusted: the same two items", async () => {
    const h = harness({ trusted: false, answers: ["Send"] });
    await h.gate.check("premortem", "p", META);
    expect(h.shown[0]?.items).toEqual(["Send", "Show full text"]);
  });

  test("Esc cancels", async () => {
    const h = harness({ answers: [undefined] });
    expect(await h.gate.check("premortem", "p", META)).toBe("cancel");
  });

  test("after Show full text the message says it writes, offering Send and Cancel", async () => {
    const h = harness({ answers: ["Show full text", "Send"] });
    expect(await h.gate.check("premortem", "p", META)).toBe("send");
    expect(h.shown[1]?.message).toContain("This writes on the Gateway.");
    expect(h.shown[1]?.items).toEqual(["Send", "Cancel"]);
  });

  test("a brief's follow-up message is unchanged", async () => {
    const h = harness({ answers: ["Show full text", "Send"] });
    h.isSkipped.mockReturnValue(false);
    await h.gate.check("brief", "p", { action: "Why", files: [], omissions: [] });
    expect(h.shown[1]?.message).toBe("Send Why to the Nimbus agent? (1 characters)");
  });
});

function payload(extra: Partial<EgressPayload>): EgressPayload {
  return {
    kind: "premortem",
    action: "Pre-mortem",
    prompt: "p",
    files: [],
    omissions: [],
    roots: [],
    ...extra,
  };
}

describe("effects and title on the preview", () => {
  test("title overrides the default", () => {
    expect(egressTitle(payload({ title: "Pre-mortem PROJ-1? This writes on the Gateway." }))).toBe(
      "Pre-mortem PROJ-1? This writes on the Gateway.",
    );
    expect(egressTitle(payload({}))).toBe("Send this to the Nimbus agent?");
  });

  test("effects come first and survive file elision", () => {
    const files = Array.from({ length: 7 }, (_, i) => ({ name: `f${i}.ts`, note: "x" }));
    const out = summarizeEgress(payload({ files, effects: ["Posts a comment."] }));
    expect(out.startsWith("This will also:")).toBe(true);
    expect(out).toContain("Posts a comment.");
    expect(out).toContain("… and 2 more");
  });

  test("full render puts effects first", () => {
    const out = renderFullEgress(payload({ effects: ["Posts a comment."] }));
    expect(out.startsWith("This will also:")).toBe(true);
  });
});
