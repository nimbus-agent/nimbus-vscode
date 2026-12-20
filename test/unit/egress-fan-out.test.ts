import { describe, expect, test } from "vitest";
import {
  createEgressGate,
  type EgressGate,
  type EgressGateDeps,
  type GateDecision,
} from "../../src/egress/gate.js";
import {
  type CancellableRunner,
  cancellableRunnerFrom,
  EgressCancelled,
  FAN_OUT_TIMEOUT_MS,
  GatewayNotConnected,
  gateRawFanOut,
  type RawFanOutClient,
} from "../../src/egress/gated-client.js";
import type { EgressMeta, EgressPayload } from "../../src/egress/preflight.js";

const META: EgressMeta = { action: "Compare Agents", files: [], omissions: [] };
const direct: CancellableRunner = async (_t, body) => body(() => false);

function fakeGate(decision: GateDecision): EgressGate & { recorded: EgressPayload[] } {
  const recorded: EgressPayload[] = [];
  return {
    recorded,
    check: async (kind, prompt, meta) => {
      recorded.push({ kind, prompt, roots: [], ...meta });
      return decision;
    },
    record: () => {},
    lastPayload: () => recorded.at(-1),
  };
}

function client(calls: unknown[][], fail: Set<string | undefined> = new Set()): RawFanOutClient {
  return {
    agentInvoke: async (input, opts) => {
      calls.push([input, opts]);
      if (fail.has(opts.agent)) throw new Error("boom");
      return { reply: `from ${opts.agent ?? "default"}` };
    },
  };
}

describe("gateRawFanOut", () => {
  test("declined: no call, EgressCancelled", async () => {
    const calls: unknown[][] = [];
    const run = gateRawFanOut(
      () => client(calls),
      fakeGate("cancel"),
      direct,
      () => 0,
    );
    await expect(run("q", [undefined, "a"], META, "Asking…")).rejects.toBeInstanceOf(
      EgressCancelled,
    );
    expect(calls).toEqual([]);
  });

  test("one check of kind compare, one client, every agent, each settled on its own", async () => {
    const calls: unknown[][] = [];
    let resolved = 0;
    const gate = fakeGate("send");
    const run = gateRawFanOut(
      () => {
        resolved++;
        return client(calls, new Set(["b"]));
      },
      gate,
      direct,
      () => 0,
    );
    const out = await run("q", [undefined, "a", "b"], META, "Asking…");
    expect(gate.recorded.map((p) => [p.kind, p.prompt])).toEqual([["compare", "q"]]);
    expect(resolved).toBe(1);
    expect(calls).toEqual([
      ["q", { stream: false, timeoutMs: FAN_OUT_TIMEOUT_MS }],
      ["q", { stream: false, agent: "a", timeoutMs: FAN_OUT_TIMEOUT_MS }],
      ["q", { stream: false, agent: "b", timeoutMs: FAN_OUT_TIMEOUT_MS }],
    ]);
    if (out === "cancelled") throw new Error("unexpected");
    expect(out.map((r) => [r.agent, r.ok])).toEqual([
      [undefined, true],
      ["a", true],
      ["b", false],
    ]);
    expect(FAN_OUT_TIMEOUT_MS).toBe(120_000);
  });

  test("no client after the preview: GatewayNotConnected", async () => {
    const run = gateRawFanOut(
      () => undefined,
      fakeGate("send"),
      direct,
      () => 0,
    );
    await expect(run("q", ["a", "b"], META, "Asking…")).rejects.toBeInstanceOf(GatewayNotConnected);
  });

  test("a cancelled wait passes through", async () => {
    const calls: unknown[][] = [];
    const run = gateRawFanOut(
      () => client(calls),
      fakeGate("send"),
      async () => "cancelled",
      () => 0,
    );
    expect(await run("q", ["a", "b"], META, "Asking…")).toBe("cancelled");
  });
});

describe("the compare kind always prompts", () => {
  test("no skip read or offered", async () => {
    const shown: string[][] = [];
    let skipReads = 0;
    const deps: EgressGateDeps = {
      window: {
        showWarningMessage: async (
          _m: string,
          _o?: { modal?: boolean; detail?: string },
          ...items: string[]
        ) => {
          shown.push(items);
          return "Send";
        },
      },
      openReadonly: async () => {},
      skips: {
        isSkipped: () => {
          skipReads++;
          return true;
        },
        setSkipped: async () => {},
        reset: async () => {},
      } as unknown as EgressGateDeps["skips"],
      isTrusted: () => true,
      roots: () => [],
      log: { error() {}, warn() {}, info() {}, debug() {} },
    };
    expect(await createEgressGate(deps).check("compare", "q", META)).toBe("send");
    expect(shown[0]).toEqual(["Send", "Show full text"]);
    expect(skipReads).toBe(0);
  });

  test("after Show full text the confirm names how many agents", async () => {
    const messages: string[] = [];
    const answers = ["Show full text", "Send"];
    const deps: EgressGateDeps = {
      window: {
        showWarningMessage: async (m: string) => {
          messages.push(m);
          return answers.shift();
        },
      },
      openReadonly: async () => {},
      skips: {
        isSkipped: () => false,
        setSkipped: async () => {},
        reset: async () => {},
      } as unknown as EgressGateDeps["skips"],
      isTrusted: () => true,
      roots: () => [],
      log: { error() {}, warn() {}, info() {}, debug() {} },
    };
    const meta = { ...META, inputs: ["a (a)", "b (b)", "c (c)"] };
    await createEgressGate(deps).check("compare", "q", meta);
    expect(messages[1]).toContain("to 3 Nimbus agents?");
    expect(messages[1]).not.toContain("the Nimbus agent");
  });
});

describe("cancellableRunnerFrom", () => {
  type Listener = () => void;
  function token() {
    let listener: Listener | undefined;
    let disposed = 0;
    return {
      fire: () => listener?.(),
      disposed: () => disposed,
      token: {
        onCancellationRequested: (cb: Listener) => {
          listener = cb;
          return {
            dispose: () => {
              disposed++;
            },
          };
        },
      },
    };
  }

  test("a cancel resolves at once and the late result is swallowed", async () => {
    const t = token();
    let finish: (v: string) => void = () => {};
    const run = cancellableRunnerFrom((_title, body) => body(t.token));
    const p = run("x", () => new Promise<string>((r) => (finish = r)));
    t.fire();
    expect(await p).toBe("cancelled");
    finish("late");
    await Promise.resolve();
    expect(t.disposed()).toBe(1);
  });

  test("a settled body resolves or rejects as itself", async () => {
    const run = cancellableRunnerFrom((_title, body) => body(token().token));
    expect(await run("x", async () => "v")).toBe("v");
    await expect(run("x", async () => Promise.reject(new Error("e")))).rejects.toThrow("e");
  });
});
