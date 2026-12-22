// Quick Ask streaming its reply into a tab, and cancelling it.

import { JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import { activateWithDeps } from "../../../src/extension.js";
import type { CancellationTokenLike, ProgressLike, WindowApi } from "../../../src/vscode-shim.js";
import { cmd, makeFixture, waitForConnect } from "./activation-fixture.js";
import { eventStream, replyStream } from "./fake-ask-stream.js";
import { type ClientLike, makeFakeClient } from "./fake-gateway-client.js";

describe("activateWithDeps", () => {
  describe("quick ask streaming", () => {
    const editor = {
      text: "x",
      selectionText: "const x = 1",
      fileName: "/p/a.ts",
      languageId: "typescript",
    };
    const ask = async (
      askStream: ReturnType<typeof vi.fn>,
      more: Partial<Parameters<typeof makeFixture>[0]> = {},
      setup?: (f: ReturnType<typeof makeFixture>) => void,
    ) => {
      const f = makeFixture({
        activeEditor: editor,
        quickPickAnswers: [{ label: "Custom question…" }],
        inputBoxAnswers: ["q"],
        openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
        ...more,
      });
      // Every modal answer and every progress notification, in order, plus
      // what the progress reported.
      const order: string[] = [];
      const reports: Array<{ message?: string }> = [];
      const warn = f.deps.window.showWarningMessage;
      f.deps.window.showWarningMessage = vi.fn((m: string, ...rest: unknown[]) => {
        if ((rest[0] as { modal?: boolean } | undefined)?.modal === true) order.push("gate");
        return (warn as (m: string, ...r: unknown[]) => Thenable<string | undefined>)(m, ...rest);
      }) as unknown as WindowApi["showWarningMessage"];
      const progress = f.deps.window.withProgress;
      f.deps.window.withProgress = ((o: { title?: string }, task: unknown) => {
        order.push(`progress:${o.title ?? ""}`);
        return progress(o as never, (p, token) =>
          (task as (p: ProgressLike, t: CancellationTokenLike) => Promise<unknown>)(
            {
              report: (v) => {
                reports.push(v);
                p.report(v);
              },
            },
            token,
          ),
        );
      }) as WindowApi["withProgress"];
      setup?.(f);
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.quickAsk")();
      return { f, order, reports };
    };

    test("the progress starts only after the gate", async () => {
      const { order } = await ask(replyStream("ok"));
      expect(order).toEqual(["gate", "progress:Nimbus is answering…"]);
    });

    test("a cancel at the gate starts no stream and no progress", async () => {
      const askStream = replyStream("ok");
      const { order } = await ask(askStream, { warnMessageClicks: [undefined] });
      expect(askStream).not.toHaveBeenCalled();
      expect(order).toEqual(["gate"]);
    });

    test("an approval request says so on the progress, and the next token clears it", async () => {
      const { reports, f } = await ask(
        eventStream([
          { type: "token", text: "a" },
          { type: "hitlBatch", requestId: "r", prompt: "ok?" },
          { type: "token", text: "b" },
          { type: "done", reply: "ab", sessionId: "s" },
        ]),
      );
      expect(reports).toEqual([{ message: "Waiting for your approval…" }, { message: "" }]);
      expect(f.openedDocs).toEqual([{ title: "Nimbus reply.md", content: "ab" }]);
    });

    test("an error after tokens stays in the tab and is shown", async () => {
      const { f } = await ask(
        eventStream([
          { type: "token", text: "part" },
          { type: "error", code: "stream_error", message: "model fell over" },
        ]),
      );
      expect(f.openedDocs).toEqual([
        { title: "Nimbus reply.md", content: "part\n\n— error: model fell over —" },
      ]);
      expect(f.warnMessages).toContain("Nimbus: couldn't answer: model fell over.");
    });

    test("a Gateway without askStream gets the update copy", async () => {
      const { f } = await ask(
        eventStream([
          { type: "error", code: "stream_start_failed", message: "Method not found (-32601)" },
        ]),
      );
      expect(f.infoMessages).toContain("Nimbus: this Gateway can't answer — update Nimbus.");
      expect(f.warnMessages.some((m) => m.includes("couldn't answer"))).toBe(false);
    });

    test("a closed transport is reported to the connection manager", async () => {
      const { f } = await ask(
        eventStream([{ type: "error", code: "transport_closed", message: "gone" }]),
      );
      expect(f.outputAppendLines.some((l) => l.includes("Gateway transport is gone"))).toBe(true);
      expect(f.warnMessages).toContain("Nimbus: couldn't answer: gone.");
    });

    // The manager's own test decides whether the message means a dead socket.
    test("any other failed start is offered to the connection manager too", async () => {
      const { f } = await ask(
        eventStream([{ type: "error", code: "stream_start_failed", message: "socket hang up" }]),
      );
      expect(f.outputAppendLines.some((l) => l.includes("Gateway transport is gone"))).toBe(true);
      expect(f.warnMessages).toContain("Nimbus: couldn't answer: socket hang up.");
    });

    test("a thrown transport error is reported and shown", async () => {
      const { f } = await ask(
        vi.fn(() => {
          throw new Error("ECONNRESET");
        }),
      );
      expect(f.outputAppendLines.some((l) => l.includes("Gateway transport is gone"))).toBe(true);
      expect(f.warnMessages).toContain("Nimbus: couldn't answer: ECONNRESET.");
    });

    test("a thrown method-not-found gets the update copy", async () => {
      const { f } = await ask(
        vi.fn(() => {
          throw new JsonRpcError("Method not found", -32601, undefined);
        }),
      );
      expect(f.infoMessages).toContain("Nimbus: this Gateway can't answer — update Nimbus.");
      expect(f.outputAppendLines.some((l) => l.includes("Gateway transport is gone"))).toBe(false);
      expect(f.warnMessages.some((m) => m.includes("couldn't answer"))).toBe(false);
    });

    test("a Gateway lost during the preview says not connected and sends nothing", async () => {
      const askStream = replyStream("ok");
      const { f } = await ask(askStream, {}, (fx) => {
        const warn = fx.deps.window.showWarningMessage;
        fx.deps.window.showWarningMessage = vi.fn(async (m: string, ...rest: unknown[]) => {
          const answer = await (
            warn as (m: string, ...r: unknown[]) => Thenable<string | undefined>
          )(m, ...rest);
          // The modal is answered after the connection has gone.
          if ((rest[0] as { modal?: boolean } | undefined)?.modal === true) {
            for (const sub of fx.ctx.subscriptions) sub.dispose();
          }
          return answer;
        }) as unknown as WindowApi["showWarningMessage"];
      });
      expect(askStream).not.toHaveBeenCalled();
      expect(f.errorMessages).toContain("Nimbus: not connected to the Gateway.");
      expect(f.openedDocs).toEqual([]);
    });
  });
});
