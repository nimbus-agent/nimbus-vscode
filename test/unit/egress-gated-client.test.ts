import { describe, expect, test } from "vitest";

import type { EgressGate } from "../../src/egress/gate.js";
import {
  EgressCancelled,
  GatewayNotConnected,
  gateAgentInvoke,
  gateAskStream,
  gateCheckedAskStream,
  gateLazyAskStream,
  isEgressCancelled,
} from "../../src/egress/gated-client.js";
import type { EgressMeta } from "../../src/egress/preflight.js";
import { fakeGate, META } from "./helpers/egress-gate-fakes.js";

describe("gateAgentInvoke", () => {
  test("forwards input and options when the gate says send", async () => {
    const seen: unknown[] = [];
    const raw = async (input: string, opts: unknown) => {
      seen.push([input, opts]);
      return { reply: "ok" };
    };
    const invoke = gateAgentInvoke(raw, fakeGate("send"), "scm");
    expect(await invoke("diff", { stream: false, agent: "a" }, META)).toEqual({ reply: "ok" });
    expect(seen).toEqual([["diff", { stream: false, agent: "a" }]]);
  });

  test("never calls the raw client when the gate cancels", async () => {
    let called = false;
    const raw = async () => {
      called = true;
      return {};
    };
    const invoke = gateAgentInvoke(raw, fakeGate("cancel"), "scm");
    await expect(invoke("diff", { stream: false }, META)).rejects.toBeInstanceOf(EgressCancelled);
    expect(called).toBe(false);
  });

  test("its rejection is recognisable, so callers stay silent instead of erroring", async () => {
    const invoke = gateAgentInvoke(async () => ({}), fakeGate("cancel"), "quickAsk");
    try {
      await invoke("q", { stream: false }, META);
      expect.unreachable("should have thrown");
    } catch (e) {
      expect(isEgressCancelled(e)).toBe(true);
    }
  });

  test("isEgressCancelled rejects unrelated errors", () => {
    expect(isEgressCancelled(new Error("socket closed"))).toBe(false);
    expect(isEgressCancelled("nope")).toBe(false);
  });

  test("passes the fixed kind through, not one the call site chose", async () => {
    const gate = fakeGate("send");
    await gateAgentInvoke(async () => ({}), gate, "quickAsk")("q", { stream: false }, META);
    expect(gate.recorded[0]?.kind).toBe("quickAsk");
  });
});

// A progress notification reading "Nimbus: asking…" while the preview is still
// on screen says the send already happened. Nothing leaks — the gate is still
// the await — but the user is being told the opposite of the truth at the exact
// moment they are deciding. Ordering it here rather than at the call sites means
// no call site can get it wrong.
describe("gateAgentInvoke progress ordering", () => {
  const runner =
    (events: string[]) =>
    async <R>(title: string, body: () => Promise<R>) => {
      events.push(`progress:${title}`);
      return body();
    };

  test("does not start progress until the gate has cleared the send", async () => {
    const events: string[] = [];
    const gate = fakeGate("send");
    const wrapped: EgressGate = {
      ...gate,
      check: async (kind, prompt, meta) => {
        events.push("gate");
        return gate.check(kind, prompt, meta);
      },
    };
    const invoke = gateAgentInvoke(
      async () => {
        events.push("send");
        return {};
      },
      wrapped,
      "quickAsk",
      runner(events),
    );
    await invoke("q", { stream: false }, META, "Nimbus: asking…");
    expect(events).toEqual(["gate", "progress:Nimbus: asking…", "send"]);
  });

  test("shows no progress at all when the gate cancels", async () => {
    const events: string[] = [];
    const invoke = gateAgentInvoke(
      async () => {
        events.push("send");
        return {};
      },
      fakeGate("cancel"),
      "scm",
      runner(events),
    );
    await expect(
      invoke("diff", { stream: false }, META, "Nimbus: reviewing changes…"),
    ).rejects.toBeInstanceOf(EgressCancelled);
    expect(events).toEqual([]);
  });

  test("sends without progress when the call site asks for none", async () => {
    const events: string[] = [];
    const invoke = gateAgentInvoke(
      async () => {
        events.push("send");
        return { reply: "ok" };
      },
      fakeGate("send"),
      "lmTool",
      runner(events),
    );
    expect(await invoke("q", { stream: false }, META)).toEqual({ reply: "ok" });
    expect(events).toEqual(["send"]);
  });

  test("with no runner injected, a progress title still sends — bare, after the gate", async () => {
    // The default runner exists for callers with no progress surface (the
    // nimbus_ask LM tool): asking for a title must not make the send vanish.
    const order: string[] = [];
    const gate = fakeGate("send");
    const invoke = gateAgentInvoke(
      async (input: string) => {
        order.push(`send:${input}`);
        return { reply: "ok" };
      },
      {
        ...gate,
        check: async (kind, prompt, meta) => {
          order.push("gate");
          return gate.check(kind, prompt, meta);
        },
      },
      "lmTool",
    );
    expect(await invoke("q", { stream: false }, META, "Nimbus: asking…")).toEqual({ reply: "ok" });
    expect(order).toEqual(["gate", "send:q"]);
  });
});

describe("gateAskStream", () => {
  test("records and returns the handle synchronously", () => {
    const handle = { streamId: "s1" };
    const gate = fakeGate("send");
    const askStream = gateAskStream(() => handle, gate, "ask", "Ask");
    // Not awaited: askStream's contract is a synchronous return.
    expect(askStream("hello", { sessionId: "x" })).toBe(handle);
    expect(gate.recorded[0]?.kind).toBe("ask");
    expect(gate.recorded[0]?.prompt).toBe("hello");
  });

  test("forwards the options object untouched", () => {
    const seen: unknown[] = [];
    const opts = { sessionId: "x" };
    const askStream = gateAskStream(
      (input: string, o?: unknown) => {
        seen.push([input, o]);
        return {};
      },
      fakeGate("send"),
      "participant",
      "Chat",
    );
    askStream("hi", opts);
    expect(seen).toEqual([["hi", opts]]);
  });
});

/**
 * `gateLazyAskStream` exists because a consumer built once can outlive a
 * reconnect. `connection-manager` closes the old `NimbusClient` and binds a NEW
 * one; the chat controller is cached for the life of its panel, so a client
 * captured at construction is stale from the first reconnect onward and every
 * call through it throws "IPC client is not connected" — while the status bar
 * still reads connected.
 */
describe("gateLazyAskStream", () => {
  const streamer = (id: string): { askStream: (i: string) => string } => ({
    askStream: (i: string) => `${id}:${i}`,
  });

  test("resolves the client at CALL time, not at construction", () => {
    let current = streamer("first");
    const gated = gateLazyAskStream(() => current, fakeGate("send"), "ask", "Ask panel", "nope");

    expect(gated("a")).toBe("first:a");

    // The reconnect: the old client is closed and a new instance is bound.
    current = streamer("second");
    expect(gated("b")).toBe("second:b");
  });

  test("keeps working across repeated reconnects", () => {
    let current = streamer("c1");
    const gated = gateLazyAskStream(() => current, fakeGate("send"), "ask", "Ask panel", "nope");
    for (const id of ["c2", "c3", "c4"]) {
      current = streamer(id);
      expect(gated("x")).toBe(`${id}:x`);
    }
  });

  test("throws the caller's not-connected message when there is no client", () => {
    const gated = gateLazyAskStream(
      () => undefined,
      fakeGate("send"),
      "ask",
      "Ask panel",
      "Nimbus is not connected to the Gateway.",
    );
    expect(() => gated("a")).toThrow(/not connected to the Gateway/);
  });

  /**
   * `gateAskStream` RECORDS rather than checks — its own comment says so: the
   * handle is returned synchronously and both askStream surfaces are
   * pass-through by design, because the text is what the user just typed. So
   * the contract to pin is that the prompt still reaches the gate's ledger, not
   * that a decision can block it. (An earlier draft of this test asserted a
   * cancelled gate would stop the call; it does not, and asserting otherwise
   * would have encoded a gate that does not exist.)
   */
  test("records the prompt on the gate before reaching the client", () => {
    const gate = fakeGate("send");
    const gated = gateLazyAskStream(() => streamer("live"), gate, "ask", "Ask panel", "nope");

    expect(gated("hello")).toBe("live:hello");
    expect(gate.recorded.at(-1)).toMatchObject({
      kind: "ask",
      prompt: "hello",
      action: "Ask panel",
    });
  });
});

/**
 * `gateCheckedAskStream` is Quick Ask's: the extension chooses that content, so
 * unlike the pass-through askStream surfaces it CHECKS — the modal decides —
 * and only then resolves the client, so a reconnect during the preview is
 * survived rather than sending through a closed one.
 */
describe("gateCheckedAskStream", () => {
  const META_QA: EgressMeta = { action: "Quick Ask", files: [], omissions: [] };

  test("does not call askStream when the gate cancels", async () => {
    let called = 0;
    const gated = gateCheckedAskStream(
      () => ({
        askStream: () => {
          called += 1;
          return "h";
        },
      }),
      fakeGate("cancel"),
      "quickAsk",
    );
    await expect(gated("p", {}, META_QA)).rejects.toBeInstanceOf(EgressCancelled);
    expect(called).toBe(0);
  });

  test("checks under the given kind, then forwards input and options", async () => {
    const gate = fakeGate("send");
    const seen: unknown[] = [];
    const gated = gateCheckedAskStream(
      () => ({
        askStream: (i: string, o?: { agent?: string }) => {
          seen.push([i, o]);
          return "handle";
        },
      }),
      gate,
      "quickAsk",
    );
    expect(await gated("p", { agent: "a" }, META_QA)).toBe("handle");
    expect(seen).toEqual([["p", { agent: "a" }]]);
    expect(gate.recorded).toEqual([expect.objectContaining({ kind: "quickAsk", prompt: "p" })]);
  });

  test("resolves the client after the gate, so a reconnect during the preview is survived", async () => {
    let current: { askStream: (i: string) => string } | undefined = {
      askStream: (i) => `old:${i}`,
    };
    const gate = fakeGate("send");
    const check = gate.check;
    gate.check = async (kind, prompt, meta) => {
      // The reconnect lands while the modal is still open.
      current = { askStream: (i) => `new:${i}` };
      return check(kind, prompt, meta);
    };
    const gated = gateCheckedAskStream(() => current, gate, "quickAsk");
    expect(await gated("p", undefined, META_QA)).toBe("new:p");
  });

  test("throws not connected when no client is left after the gate", async () => {
    let current: { askStream: (i: string) => string } | undefined = { askStream: (i) => i };
    const gate = fakeGate("send");
    const check = gate.check;
    gate.check = async (kind, prompt, meta) => {
      current = undefined;
      return check(kind, prompt, meta);
    };
    const gated = gateCheckedAskStream(() => current, gate, "quickAsk");
    const err = await gated("p", undefined, META_QA).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GatewayNotConnected);
    expect((err as Error).message).toBe("not connected");
  });
});
