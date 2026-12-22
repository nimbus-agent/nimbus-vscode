import { JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import { describeAuditError } from "../../src/audit/errors.js";
import { pickSession } from "../../src/sessions/pick.js";
import { byLabel, DAY, decision, harness, NOW, session } from "./helpers/audit-commands-harness.js";

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";

describe("not connected", () => {
  test.each([
    "nimbus.showApprovalHistory",
    "nimbus.showToolCalls",
    "nimbus.verifyAuditChain",
  ] as const)("%s shows the error before any prompt", async (id) => {
    const h = harness({ connected: false });
    await h.commands[id]();
    expect(h.window.showErrorMessage).toHaveBeenCalledWith(NOT_CONNECTED);
    expect(h.window.showQuickPick).not.toHaveBeenCalled();
    expect(h.window.withProgress).not.toHaveBeenCalled();
  });
});

describe("approval history", () => {
  test("pages until hasMore is false and opens one document", async () => {
    const pages = [
      { decisions: [decision(30)], hasMore: true, nextCursor: { id: 30 } },
      { decisions: [decision(20)], hasMore: true, nextCursor: { id: 20 } },
      { decisions: [decision(10)], hasMore: false, nextCursor: null },
    ];
    const auditConsentHistory = vi.fn(async (..._a: unknown[]) => pages.shift());
    const h = harness({ client: { auditConsentHistory } });
    await h.commands["nimbus.showApprovalHistory"]();
    expect(auditConsentHistory).toHaveBeenCalledTimes(3);
    expect(auditConsentHistory.mock.calls[0]?.[0]).toEqual({ limit: 100, sinceMs: NOW - DAY });
    expect(auditConsentHistory.mock.calls[1]?.[0]).toEqual({
      limit: 100,
      sinceMs: NOW - DAY,
      cursor: { id: 30 },
    });
    expect(h.openMarkdown).toHaveBeenCalledTimes(1);
    const [title, content] = h.openMarkdown.mock.calls[0] ?? [];
    expect(title).toBe("Approval history.md");
    expect(content).toContain("Last 24 hours · All decisions");
    expect(h.window.withProgress.mock.calls[0]?.[0]).toEqual({
      location: 15,
      title: "Reading approval history…",
      cancellable: true,
    });
  });

  test("passes the picked decision filter and the all-time window", async () => {
    const auditConsentHistory = vi.fn(async (..._a: unknown[]) => ({
      decisions: [decision(1)],
      hasMore: false,
      nextCursor: null,
    }));
    const h = harness({
      client: { auditConsentHistory },
      pick: byLabel("All time", "Rejected"),
    });
    await h.commands["nimbus.showApprovalHistory"]();
    expect(auditConsentHistory.mock.calls[0]?.[0]).toEqual({ limit: 100, decision: "rejected" });
  });

  test("a cursor that repeats ends the loop after the second page", async () => {
    const auditConsentHistory = vi.fn(async (..._a: unknown[]) => ({
      decisions: [decision(5)],
      hasMore: true,
      nextCursor: { id: 5 },
    }));
    const h = harness({ client: { auditConsentHistory } });
    await h.commands["nimbus.showApprovalHistory"]();
    expect(auditConsentHistory).toHaveBeenCalledTimes(2);
    expect(h.openMarkdown).toHaveBeenCalledTimes(1);
    // Stopped by the repeat, not the cap: no "Gateway holds more" note, but
    // the early stop is said.
    expect(h.openMarkdown.mock.calls[0]?.[1]).not.toContain("the Gateway holds more");
    expect(h.openMarkdown.mock.calls[0]?.[1]).toContain(
      "The Gateway's paging stopped early; older decisions were not checked.",
    );
  });

  test("a last page with hasMore false is not an early stop", async () => {
    const h = harness();
    await h.commands["nimbus.showApprovalHistory"]();
    expect(h.openMarkdown.mock.calls[0]?.[1]).not.toContain("paging stopped early");
  });

  test("the 1,000 cap with more on the Gateway says so", async () => {
    let next = 100_000;
    const auditConsentHistory = vi.fn(async (..._a: unknown[]) => {
      const ds = Array.from({ length: 100 }, (_, i) => decision(next - i));
      next -= 100;
      return { decisions: ds, hasMore: true, nextCursor: { id: next } };
    });
    const h = harness({ client: { auditConsentHistory } });
    await h.commands["nimbus.showApprovalHistory"]();
    expect(auditConsentHistory).toHaveBeenCalledTimes(10);
    expect(h.openMarkdown.mock.calls[0]?.[1]).toContain(
      "Showing the newest 1,000 decisions; the Gateway holds more.",
    );
  });

  test("cancel during paging opens nothing", async () => {
    let h: ReturnType<typeof harness> | undefined;
    const auditConsentHistory = vi.fn(async (..._a: unknown[]) => {
      h?.cancel();
      return { decisions: [decision(9)], hasMore: true, nextCursor: { id: 9 } };
    });
    h = harness({ client: { auditConsentHistory } });
    await h.commands["nimbus.showApprovalHistory"]();
    expect(auditConsentHistory).toHaveBeenCalledTimes(1);
    expect(h.openMarkdown).not.toHaveBeenCalled();
    expect(h.window.showInformationMessage).not.toHaveBeenCalled();
  });

  test("zero decisions shows the info message and no document", async () => {
    const auditConsentHistory = vi.fn(async (..._a: unknown[]) => ({
      decisions: [],
      hasMore: false,
      nextCursor: null,
    }));
    const h = harness({ client: { auditConsentHistory } });
    await h.commands["nimbus.showApprovalHistory"]();
    expect(h.window.showInformationMessage).toHaveBeenCalledWith(
      "Nimbus: no approval decisions in that window.",
      {},
    );
    expect(h.openMarkdown).not.toHaveBeenCalled();
  });

  test("Esc at either pick stops", async () => {
    const first = harness({ pick: () => undefined });
    await first.commands["nimbus.showApprovalHistory"]();
    expect(first.window.showQuickPick).toHaveBeenCalledTimes(1);
    expect(first.client.auditConsentHistory).not.toHaveBeenCalled();

    let n = 0;
    const second = harness({ pick: (items) => (n++ === 0 ? items[0] : undefined) });
    await second.commands["nimbus.showApprovalHistory"]();
    expect(second.window.showQuickPick).toHaveBeenCalledTimes(2);
    expect(second.client.auditConsentHistory).not.toHaveBeenCalled();
  });
});

describe("verify", () => {
  test("calls auditVerify with full: true under a non-cancellable progress", async () => {
    const h = harness();
    await h.commands["nimbus.verifyAuditChain"]();
    expect(h.client.auditVerify).toHaveBeenCalledWith({ full: true });
    expect(h.window.withProgress.mock.calls[0]?.[0]).toEqual({
      location: 15,
      title: "Verifying the audit chain…",
    });
    expect(h.window.showInformationMessage).toHaveBeenCalledWith(
      "Audit chain intact — 42 rows verified.",
      {},
    );
  });

  test.each([
    [1, "Audit chain intact — 1 row verified."],
    [12_345, "Audit chain intact — 12,345 rows verified."],
  ])("%d verified rows read as a counted noun", async (verifiedRows, text) => {
    const h = harness({
      client: {
        auditVerify: vi.fn(async () => ({ ok: true, verifiedRows, lastVerifiedId: verifiedRows })),
      },
    });
    await h.commands["nimbus.verifyAuditChain"]();
    expect(h.window.showInformationMessage).toHaveBeenCalledWith(text, {});
  });

  test("a broken chain with a reason", async () => {
    const h = harness({
      client: {
        auditVerify: vi.fn(async () => ({
          ok: false,
          verifiedRows: 6,
          lastVerifiedId: 6,
          firstBreakAtId: 7,
          reason: "hash mismatch",
        })),
      },
    });
    await h.commands["nimbus.verifyAuditChain"]();
    expect(h.window.showErrorMessage).toHaveBeenCalledWith(
      "Audit chain broke at row 7: hash mismatch.",
    );
  });

  test("a broken chain without an id or reason", async () => {
    const h = harness({
      client: {
        auditVerify: vi.fn(async () => ({ ok: false, verifiedRows: 0, lastVerifiedId: 0 })),
      },
    });
    await h.commands["nimbus.verifyAuditChain"]();
    expect(h.window.showErrorMessage).toHaveBeenCalledWith("Audit chain broke at row ?.");
  });
});

describe("errors", () => {
  test("a -32601 reads as an old Gateway and is not a transport failure", async () => {
    const h = harness({
      client: {
        auditConsentHistory: vi.fn(async () => {
          throw new JsonRpcError("nope", -32601, undefined);
        }),
      },
    });
    await h.commands["nimbus.showApprovalHistory"]();
    expect(h.window.showErrorMessage).toHaveBeenCalledWith(
      "Nimbus: this Gateway can't show approval history — update Nimbus.",
    );
    expect(h.noteTransportFailure).not.toHaveBeenCalled();
    expect(h.logged.filter((l) => l.startsWith("warn:"))).toHaveLength(1);
  });

  test("a plain error is a transport failure and logs at warn", async () => {
    const err = new Error("pipe");
    const h = harness({
      client: {
        auditVerify: vi.fn(async () => {
          throw err;
        }),
      },
    });
    await h.commands["nimbus.verifyAuditChain"]();
    expect(h.window.showErrorMessage).toHaveBeenCalledWith(
      "Nimbus: couldn't verify the audit chain: pipe.",
    );
    expect(h.noteTransportFailure).toHaveBeenCalledTimes(1);
    expect(h.noteTransportFailure).toHaveBeenCalledWith(err);
    expect(h.logged).toContain("warn:Nimbus: couldn't verify the audit chain: pipe.");
  });

  test("a failing session list is reported under show tool calls", async () => {
    const h = harness({ pick: byLabel("A session…") });
    h.listSessions.mockRejectedValueOnce(new Error("gone"));
    await h.commands["nimbus.showToolCalls"]();
    expect(h.window.showErrorMessage).toHaveBeenCalledWith(
      "Nimbus: couldn't show tool calls: gone.",
    );
  });

  test("describeAuditError is pure", () => {
    expect(describeAuditError(new JsonRpcError("x", -32601, undefined), "show tool calls")).toEqual(
      {
        text: "Nimbus: this Gateway can't show tool calls — update Nimbus.",
        transport: false,
      },
    );
    expect(
      describeAuditError(new JsonRpcError("refused", -32000, undefined), "show tool calls"),
    ).toEqual({
      text: "Nimbus: couldn't show tool calls: refused.",
      transport: false,
    });
    expect(describeAuditError(new Error("pipe"), "verify the audit chain")).toEqual({
      text: "Nimbus: couldn't verify the audit chain: pipe.",
      transport: true,
    });
  });
});

describe("pickSession", () => {
  test("offers sessions sorted pinned first and returns the pick", async () => {
    const showQuickPick = vi.fn(
      async (items: readonly { label: string }[], _o?: unknown) => items[0],
    );
    const sessions = [
      session({ sessionId: "s1", title: "Alpha" }),
      session({ sessionId: "s2", title: "Pinned", pinned: true, pinnedAt: NOW - 5 }),
    ];
    const picked = await pickSession({ showQuickPick } as never, sessions, NOW);
    expect(showQuickPick.mock.calls[0]?.[0].map((i) => i.label)).toEqual(["Pinned", "Alpha"]);
    expect(showQuickPick.mock.calls[0]?.[1]).toEqual({
      placeHolder: "Pick a session",
      matchOnDescription: true,
    });
    expect(picked?.sessionId).toBe("s2");
  });

  test("Esc returns undefined", async () => {
    const showQuickPick = vi.fn(async () => undefined);
    expect(await pickSession({ showQuickPick } as never, [session()], NOW)).toBeUndefined();
  });
});
