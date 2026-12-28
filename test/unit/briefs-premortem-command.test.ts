import { AgentBriefError, AgentTimeoutError, type PremortemBrief } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import {
  PREMORTEM_MEMENTO_KEY,
  type PremortemDeps,
  runPremortem,
} from "../../src/briefs/premortem-command.js";
import { EgressCancelled, GatewayNotConnected } from "../../src/egress/gated-client.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { rpcError } from "./helpers/rpc-error.js";

const BRIEF = {
  epic: null,
  watchers: [],
  services: [],
  risks: [],
  cohort: null,
  themes: [],
  gaps: [],
} as unknown as PremortemBrief;

function rpc(code: number, message = "boom"): Error {
  return rpcError(code, message);
}

function make(over: Partial<PremortemDeps> = {}) {
  const store = new Map<string, unknown>();
  const gated = vi.fn(async () => BRIEF);
  const input = vi.fn(
    async (_o: { prompt: string; value: string }) => "PROJ-1" as string | undefined,
  );
  const error = vi.fn(async (_m: string, ..._i: string[]) => undefined as string | undefined);
  const open = vi.fn(async (_t: string, _c: string) => {});
  const update = vi.fn(async (k: string, v: unknown) => {
    store.set(k, v);
  });
  const deps: PremortemDeps = {
    gated: gated as unknown as PremortemDeps["gated"],
    connected: () => true,
    latch: createUnsupportedLatch(),
    input: input as unknown as PremortemDeps["input"],
    memento: { get: (k) => store.get(k), update },
    open,
    error: error as unknown as PremortemDeps["error"],
    now: () => 0,
    ...over,
  };
  return { deps, gated, input, error, open, update, store };
}

const { renderPremortem } = vi.hoisted(() => ({
  renderPremortem: vi.fn((_b: unknown, _now: number) => "# rendered"),
}));
vi.mock("../../src/briefs/render-premortem.js", () => ({ renderPremortem }));

describe("runPremortem", () => {
  test("prefills the stored ref, else empty", async () => {
    const a = make();
    await runPremortem(a.deps);
    expect(a.input.mock.calls[0]?.[0].value).toBe("");
    const b = make();
    b.store.set(PREMORTEM_MEMENTO_KEY, "OLD-9");
    await runPremortem(b.deps);
    expect(b.input.mock.calls[0]?.[0].value).toBe("OLD-9");
  });

  test("Escape sends nothing", async () => {
    const t = make();
    t.input.mockResolvedValue(undefined);
    await runPremortem(t.deps);
    expect(t.gated).not.toHaveBeenCalled();
  });

  test("disconnected says so before asking for an epic", async () => {
    const t = make({ connected: () => false });
    await runPremortem(t.deps);
    expect(t.error).toHaveBeenCalledWith("Nimbus: not connected to the Gateway.");
    expect(t.input).not.toHaveBeenCalled();
    expect(t.gated).not.toHaveBeenCalled();
  });

  test("an invalid ref that gets past the box is still not sent", async () => {
    const t = make();
    t.input.mockResolvedValue("   ");
    await runPremortem(t.deps);
    expect(t.gated).not.toHaveBeenCalled();
    expect(t.update).not.toHaveBeenCalled();
  });

  test("a rejection that is not an Error is shown as its text", async () => {
    const t = make();
    t.gated.mockRejectedValue("socket closed");
    await runPremortem(t.deps);
    expect(t.error).toHaveBeenCalledWith("socket closed", "Retry");
  });

  test("the meta names the write", async () => {
    const t = make();
    await runPremortem(t.deps);
    const [ref, meta, title] = t.gated.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
      string,
    ];
    expect(ref).toBe("PROJ-1");
    expect(meta).toMatchObject({
      action: "Pre-mortem",
      files: [],
      inputs: ["epic: PROJ-1"],
      title: "Pre-mortem PROJ-1? This writes on the Gateway.",
    });
    expect(String((meta.effects as string[])[0])).toContain("creates two paused watchers");
    expect(String((meta.omissions as string[])[0])).toContain("synthesis model");
    expect(title).toContain("PROJ-1");
  });

  test("stores the ref only after a successful send, and opens the tab", async () => {
    const t = make();
    await runPremortem(t.deps);
    expect(t.store.get(PREMORTEM_MEMENTO_KEY)).toBe("PROJ-1");
    expect(t.open.mock.calls[0]?.[0]).toBe("Pre-mortem — PROJ-1.md");
    const f = make();
    f.gated.mockRejectedValue(new EgressCancelled());
    await runPremortem(f.deps);
    expect(f.update).not.toHaveBeenCalled();
    expect(f.error).not.toHaveBeenCalled();
  });

  test("a UI failure after the send never re-sends and never offers Retry", async () => {
    renderPremortem.mockClear();
    const t = make();
    t.open.mockRejectedValue(new Error("tab\nbroke"));
    await runPremortem(t.deps);
    expect(t.gated).toHaveBeenCalledTimes(1);
    expect(renderPremortem).toHaveBeenCalledWith(BRIEF, 0);
    expect(t.open).toHaveBeenCalledWith("Pre-mortem — PROJ-1.md", "# rendered");
    expect(t.error).toHaveBeenCalledTimes(1);
    expect(t.error.mock.calls[0]).toEqual([
      "The pre-mortem ran and may have written watchers, but its report could not be shown: tab broke",
    ]);
    const u = make();
    u.update.mockRejectedValue(new Error("memento"));
    await runPremortem(u.deps);
    expect(u.gated).toHaveBeenCalledTimes(1);
    expect(u.error).not.toHaveBeenCalled();
    expect(u.open).toHaveBeenCalled();
  });

  test("not connected: no Retry", async () => {
    const t = make();
    t.gated.mockRejectedValue(new GatewayNotConnected());
    await runPremortem(t.deps);
    expect(t.error).toHaveBeenCalledWith("Nimbus: not connected to the Gateway.");
  });

  test("-32601 latches, and the next run says so before asking for input", async () => {
    const t = make();
    t.gated.mockRejectedValue(rpc(-32601));
    await runPremortem(t.deps);
    expect(t.error).toHaveBeenCalledWith("This Gateway has no pre-mortem agent");
    t.input.mockClear();
    await runPremortem(t.deps);
    expect(t.input).not.toHaveBeenCalled();
    expect(t.error).toHaveBeenCalledTimes(2);
  });

  test("-32602 and AgentBriefError show the message with no Retry", async () => {
    for (const e of [
      rpc(-32602, "epicRef must be 1-1024"),
      new AgentBriefError("premortem", "s1", "unresolvable epic"),
    ]) {
      const t = make();
      t.gated.mockRejectedValue(e);
      await runPremortem(t.deps);
      expect(t.error).toHaveBeenCalledTimes(1);
      expect(t.error.mock.calls[0]).toHaveLength(1);
      expect(t.gated).toHaveBeenCalledTimes(1);
    }
  });

  test("a timeout offers Retry, which re-runs the whole flow", async () => {
    const t = make();
    t.gated.mockRejectedValueOnce(new AgentTimeoutError("premortem", "", 120000));
    t.error.mockResolvedValueOnce("Retry");
    await runPremortem(t.deps);
    expect(t.error.mock.calls[0]?.[0]).toBe(
      "The pre-mortem did not answer within 2 minutes. The Gateway may already have created its paused watchers; running it again shows them as already present.",
    );
    expect(t.error.mock.calls[0]?.[1]).toBe("Retry");
    expect(t.gated).toHaveBeenCalledTimes(2);
    expect(t.open).toHaveBeenCalledTimes(1);
  });

  test("another error offers Retry; declining stops", async () => {
    const t = make();
    t.gated.mockRejectedValue(new Error("kaput"));
    await runPremortem(t.deps);
    expect(t.error).toHaveBeenCalledWith("kaput", "Retry");
    expect(t.gated).toHaveBeenCalledTimes(1);
  });

  test("the input validator rejects a bad ref", async () => {
    const t = make();
    await runPremortem(t.deps);
    const first = t.input.mock.calls[0];
    if (first === undefined) throw new Error("no input call");
    const v = (first[0] as unknown as { validateInput(v: string): string | undefined })
      .validateInput;
    expect(v("")).toBeDefined();
    expect(v("PROJ-1")).toBeUndefined();
  });
});
