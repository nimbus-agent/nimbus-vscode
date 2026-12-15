import { type ApprovalProposal, JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import {
  APPROVALS_FORBIDDEN,
  APPROVALS_LIST_METHOD,
  APPROVALS_UNSUPPORTED,
  type ApprovalsClientLike,
  approvalsErrorToken,
  classifyApprovalsError,
} from "../../src/approvals/client.js";
import { createApprovalsQueueCache } from "../../src/approvals/queue-cache.js";
import type { Logger } from "../../src/logging.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";

const proposal = (id: string, extra: Partial<ApprovalProposal> = {}): ApprovalProposal => ({
  id,
  actionType: "github.comment",
  wave: 2,
  typedConfirm: false,
  label: "SECRET-LABEL",
  labelSource: "declared",
  summary: "SECRET-SUMMARY",
  createdAt: 0,
  expiresAt: 3_600_000,
  ...extra,
});
const list1 = { proposals: [proposal("cap_1")] };
const list2 = { proposals: [proposal("cap_2")] };

function setup(impl: () => Promise<{ proposals: ApprovalProposal[] }>) {
  let t = 0;
  const calls = vi.fn(impl);
  const client: ApprovalsClientLike = {
    approvalsList: calls,
    approvalsGet: vi.fn(),
  };
  const latch = createUnsupportedLatch();
  const log: Logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  let have: ApprovalsClientLike | undefined = client;
  const cache = createApprovalsQueueCache({ client: () => have, now: () => t, log, latch });
  return {
    cache,
    calls,
    latch,
    log,
    advance: (ms: number) => {
      t += ms;
    },
    drop: () => {
      have = undefined;
    },
  };
}
const capture = (token: string, message: string) =>
  new JsonRpcError(message, -32001, { code: token });
const notFound = () => Object.assign(new Error("Method not found"), { code: -32601 });

describe("approvals error classifier", () => {
  it("reads the token from the error's data, as the Gateway sends it", () => {
    const e = capture("ERR_CAPTURE_FORBIDDEN_CLIENT", "the approvals queue needs a connection");
    expect(approvalsErrorToken(e)).toBe("ERR_CAPTURE_FORBIDDEN_CLIENT");
    expect(classifyApprovalsError(e)).toBe("forbidden");
  });

  it("a missing method is unsupported, anything else failed", () => {
    expect(classifyApprovalsError(notFound())).toBe("unsupported");
    expect(classifyApprovalsError(new Error("socket closed"))).toBe("failed");
    expect(classifyApprovalsError(capture("ERR_CAPTURE_NOT_FOUND", "no capture"))).toBe("failed");
  });
});

describe("approvals queue cache", () => {
  it("returns the proposals with the time read", async () => {
    const s = setup(async () => list1);
    expect(await s.cache.get({ maxAgeMs: 0 })).toEqual({
      kind: "ok",
      proposals: list1.proposals,
      at: 0,
    });
    expect(s.calls).toHaveBeenCalledWith();
  });

  it("maxAgeMs decides whether a stored read is reused", async () => {
    const s = setup(async () => list1);
    await s.cache.get({ maxAgeMs: 0 });
    s.advance(59_999);
    await s.cache.get({ maxAgeMs: 60_000 });
    expect(s.calls).toHaveBeenCalledTimes(1);
    s.advance(2);
    await s.cache.get({ maxAgeMs: 60_000 });
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("coalesces concurrent gets", async () => {
    const s = setup(async () => list1);
    await Promise.all([
      s.cache.get({ maxAgeMs: 0 }),
      s.cache.get({ maxAgeMs: 0, ignoreBackoff: true }),
    ]);
    expect(s.calls).toHaveBeenCalledTimes(1);
  });

  it("a failure backs off 30 s unless ignoreBackoff", async () => {
    let fail = true;
    const s = setup(async () => {
      if (fail) throw new Error("down");
      return list1;
    });
    const r = await s.cache.get({ maxAgeMs: 0 });
    expect(r).toEqual({ kind: "failed", message: "down" });
    s.advance(29_999);
    expect(await s.cache.get({ maxAgeMs: 0 })).toEqual(r);
    expect(s.calls).toHaveBeenCalledTimes(1);
    fail = false;
    expect((await s.cache.get({ maxAgeMs: 0, ignoreBackoff: true })).kind).toBe("ok");
    expect(s.calls).toHaveBeenCalledTimes(2);
  });

  it("lastGood survives a failure and clear forgets it", async () => {
    let n = 0;
    const s = setup(async () => {
      n++;
      if (n === 2) throw new Error("boom");
      return list1;
    });
    await s.cache.get({ maxAgeMs: 0 });
    s.advance(10);
    await s.cache.get({ maxAgeMs: 0 });
    expect(s.cache.lastGood()).toEqual({ proposals: list1.proposals, at: 0 });
    s.cache.clear();
    expect(s.cache.lastGood()).toBeUndefined();
  });

  it("disconnected when there is no client", async () => {
    const s = setup(async () => list1);
    s.drop();
    expect(await s.cache.get({ maxAgeMs: 0 })).toEqual({ kind: "disconnected" });
  });

  it("-32601 latches unsupported; clear deletes only its own latch", async () => {
    const s = setup(async () => {
      throw notFound();
    });
    s.latch.set("oncall.now", "other");
    const r = await s.cache.get({ maxAgeMs: 0 });
    expect(r).toEqual({ kind: "unsupported", message: APPROVALS_UNSUPPORTED });
    expect(await s.cache.get({ maxAgeMs: 0, ignoreBackoff: true })).toEqual(r);
    expect(s.calls).toHaveBeenCalledTimes(1);
    s.cache.clear();
    expect(s.latch.get(APPROVALS_LIST_METHOD)).toBeUndefined();
    expect(s.latch.get("oncall.now")).toBe("other");
  });

  it("latches a forbidden client like an unsupported method", async () => {
    const s = setup(async () => {
      throw new JsonRpcError(
        "the approvals queue needs a connection that declared cli, ui or editor",
        -32001,
        { code: "ERR_CAPTURE_FORBIDDEN_CLIENT" },
      );
    });
    expect(await s.cache.get({ maxAgeMs: 0 })).toEqual({
      kind: "unsupported",
      message: APPROVALS_FORBIDDEN,
    });
    await s.cache.get({ maxAgeMs: 0, ignoreBackoff: true });
    expect(s.calls).toHaveBeenCalledTimes(1);
  });

  it("a read started before clear() lands nothing", async () => {
    let release: (r: { proposals: ApprovalProposal[] }) => void = () => {};
    let first = true;
    const s = setup(() => {
      if (first) {
        first = false;
        return new Promise((res) => {
          release = res;
        });
      }
      return Promise.resolve(list2);
    });
    const p = s.cache.get({ maxAgeMs: 0 });
    s.cache.clear();
    release(list1);
    await p;
    expect(s.cache.lastGood()).toBeUndefined();
    await s.cache.get({ maxAgeMs: 60_000 });
    expect(s.cache.lastGood()?.proposals).toBe(list2.proposals);
  });

  it("never logs agent text", async () => {
    const s = setup(async () => list1);
    await s.cache.get({ maxAgeMs: 0 });
    const all = JSON.stringify([
      vi.mocked(s.log.info).mock.calls,
      vi.mocked(s.log.debug).mock.calls,
      vi.mocked(s.log.warn).mock.calls,
    ]);
    expect(all).not.toContain("SECRET-LABEL");
    expect(all).not.toContain("SECRET-SUMMARY");
  });
});
