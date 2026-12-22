// The audit commands reached through activation.

import { describe, expect, test, vi } from "vitest";
import { workspace as vscodeWorkspace } from "vscode";
import { activateWithDeps } from "../../../src/extension.js";
import type { SessionSummary as SessionRow } from "../../../src/sidebar/sessions.js";
import { cmd, makeFixture, waitForConnect } from "./activation-fixture.js";
import { type ClientLike, disconnectedClient, makeFakeClient } from "./fake-gateway-client.js";

describe("activateWithDeps", () => {
  describe("audit commands", () => {
    const sessionRow = (sessionId: string): { payload: SessionRow } => ({
      payload: {
        sessionId,
        lastWriteAt: 1,
        chunkCount: 2,
        title: null,
        pinned: false,
        pinnedAt: null,
      },
    });
    const call = (over: Record<string, unknown> = {}) => ({
      id: 1,
      toolId: "fs.read",
      service: "filesystem",
      status: "ok",
      calledAt: 1_700_000_000_000,
      durationMs: 5,
      sessionId: "abcdef1234567890",
      params: { path: "src/a.ts" },
      resultEnvelope: "{}",
      ...over,
    });
    // Picks the offered item whose label matches, so its own `pick` runs.
    const answerScope = (
      f: ReturnType<typeof makeFixture>,
      label: string,
      seen: string[][],
    ): void => {
      vi.mocked(f.deps.window.showQuickPick).mockImplementationOnce((async (items: unknown) => {
        const list = (await items) as Array<{ label: string }>;
        seen.push(list.map((i) => i.label));
        return list.find((i) => i.label === label);
      }) as never);
    };

    test("registers the three audit commands", async () => {
      const f = makeFixture({});
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      for (const id of [
        "nimbus.showApprovalHistory",
        "nimbus.showToolCalls",
        "nimbus.verifyAuditChain",
      ]) {
        expect(f.commandHandlers.has(id), `command ${id} missing`).toBe(true);
      }
    });

    test("Show Tool Calls from a Sessions row reads that session and opens a read-only document", async () => {
      const auditToolCalls = vi.fn(async () => ({
        toolCalls: [call()],
        hasMore: false,
        nextCursor: null,
      }));
      const f = makeFixture({
        openClient: makeFakeClient({ auditToolCalls } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const result = cmd(f, "nimbus.showToolCalls")(sessionRow("abcdef1234567890"));
      expect(result).toBeInstanceOf(Promise);
      await result;
      expect(auditToolCalls).toHaveBeenCalledWith({ sessionId: "abcdef1234567890", limit: 100 });
      expect(f.openedDocs).toHaveLength(1);
      expect(f.openedDocs[0]?.title).toBe("Tool calls — session abcdef12.md");
      expect(f.openedDocs[0]?.content).toContain("fs.read");
    });

    test("Verify Audit Chain runs the full, idempotent verify", async () => {
      const auditVerify = vi.fn(async () => ({ ok: true, verifiedRows: 42 }));
      const f = makeFixture({
        openClient: makeFakeClient({ auditVerify } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.verifyAuditChain")();
      expect(auditVerify).toHaveBeenCalledWith({ full: true });
      expect(f.infoMessages).toContain("Audit chain intact — 42 rows verified.");
    });

    test("an audit command while disconnected says so and prompts for nothing", async () => {
      const f = makeFixture({ openClient: disconnectedClient() });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.showApprovalHistory")();
      expect(f.errorMessages).toContain("Nimbus: not connected to the Gateway.");
      expect(f.deps.window.showQuickPick).not.toHaveBeenCalled();
    });

    test("the file scope is offered for a file inside folder 0 and matches its path", async () => {
      const auditToolCalls = vi.fn(async () => ({
        toolCalls: [call(), call({ id: 2, params: { path: "src/b.ts" } })],
        hasMore: false,
        nextCursor: null,
      }));
      const f = makeFixture({
        openClient: makeFakeClient({ auditToolCalls } as unknown as Partial<ClientLike>),
        workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
        activeEditor: { text: "x", fileName: "/home/dev/proj/src/a.ts" },
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const seen: string[][] = [];
      answerScope(f, "Calls mentioning this file", seen);
      await cmd(f, "nimbus.showToolCalls")();
      expect(seen[0]).toContain("Calls mentioning this file");
      expect(f.openedDocs[0]?.title).toBe("Tool calls — a.ts.md");
      expect(f.openedDocs[0]?.content).toContain("`src/a.ts`");
      expect(f.openedDocs[0]?.content).not.toContain("src/b.ts");
    });

    test.each([
      ["outside folder 0", "/home/dev/other/a.ts", "file"],
      ["not a file: document", "/home/dev/proj/src/a.ts", "untitled"],
    ])("the file scope is not offered for an editor %s", async (_label, fileName, scheme) => {
      const f = makeFixture({
        workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
        activeEditor: { text: "x", fileName, scheme },
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const seen: string[][] = [];
      answerScope(f, "nothing", seen);
      await cmd(f, "nimbus.showToolCalls")();
      expect(seen[0]).not.toContain("Calls mentioning this file");
      expect(seen[0]).toContain("All recent calls");
    });

    test("a failing session list under Show Tool Calls is reported once, by the audit command", async () => {
      const sessionList = vi.fn(async () => {
        throw new Error("socket closed");
      });
      const f = makeFixture({
        openClient: makeFakeClient({ sessionList } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const seen: string[][] = [];
      answerScope(f, "A session…", seen);
      await cmd(f, "nimbus.showToolCalls")();
      expect(f.errorMessages).toEqual(["Nimbus: couldn't show tool calls: socket closed."]);
      expect(f.outputAppendLines.some((l) => l.includes("loadSessions sessionList failed"))).toBe(
        false,
      );
    });
  });

  test("falls back to the real read-only JSON opener when none is injected", async () => {
    const f = makeFixture({ realAuditDetail: true });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // Drives createReadonlyJsonOpener → registerTextDocumentContentProvider →
    // openTextDocument → showTextDocument against the vscode stub.
    const opened = vi.spyOn(vscodeWorkspace, "openTextDocument");
    await expect(
      cmd(
        f,
        "nimbus.openAuditEntry",
      )({
        id: 9,
        actionType: "x",
        hitlStatus: "rejected",
        actionJson: "{}",
        timestamp: 1,
      }),
    ).resolves.toBeUndefined();
    expect(opened).toHaveBeenCalledTimes(1);
    opened.mockRestore();
  });
});
