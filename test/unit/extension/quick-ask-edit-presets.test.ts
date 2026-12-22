// Quick Ask edit presets: the whole-line instruction, the diff, and when it is refused.

import { describe, expect, test, vi } from "vitest";
import { REDACTION_NOTE } from "../../../src/egress/preflight.js";
import { activateWithDeps } from "../../../src/extension.js";
import { noTargetNote } from "../../../src/quick-ask-edit.js";
import type { WindowApi } from "../../../src/vscode-shim.js";
import { cmd, deferred, flush, makeFixture, waitForConnect } from "./activation-fixture.js";
import { eventStream, replyStream } from "./fake-ask-stream.js";
import { type ClientLike, makeFakeClient } from "./fake-gateway-client.js";

describe("activateWithDeps", () => {
  describe("quick ask edit presets", () => {
    const FIX = {
      label: "Fix",
      preset: { label: "Fix", prompt: "Fix this.", edit: true as const },
    };
    const EXPLAIN = { label: "Explain", preset: { label: "Explain", prompt: "Explain this." } };
    const line2 = (text = "a\nb\nc\n") => ({
      text,
      startLine: 1,
      endLine: 1,
      fileName: "/p/a.ts",
      languageId: "typescript",
    });
    const asking = (calls: string[], reply = "ok") =>
      makeFakeClient({
        askStream: replyStream(reply, (input) => calls.push(input)),
      } as unknown as Partial<ClientLike>);

    test("an edit preset sends the edit instruction for the selected lines", async () => {
      const calls: string[] = [];
      const f = makeFixture({
        activeEditor: line2(),
        quickPickAnswers: [FIX],
        inputBoxAnswers: ["fix it"],
        openClient: asking(calls),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.quickAsk")();
      const input = calls[0] ?? "";
      expect(input).toContain(
        "fix it\n\nReply with the replacement for the whole of line 2, as a single fenced code block",
      );
      expect(input.indexOf("Reply with the replacement")).toBeLessThan(input.indexOf("```"));
      expect(input).toContain("```typescript\nb\n```");
    });

    test("an edit preset's preview says it asks for an edit", async () => {
      const f = makeFixture({
        activeEditor: line2(),
        quickPickAnswers: [FIX],
        inputBoxAnswers: ["fix it"],
        openClient: asking([]),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.quickAsk")();
      const detail = vi
        .mocked(f.deps.window.showWarningMessage)
        .mock.calls.map((c) => (c[1] as { detail?: string } | undefined)?.detail ?? "")
        .find((d) => d.includes("Quick Ask"));
      expect(detail).toContain("The reply is requested as a code edit of line 2.");
      expect(detail).toContain("a.ts — line 2");
      expect(detail).toContain(REDACTION_NOTE);
    });

    test("the context is captured after the input box", async () => {
      const calls: string[] = [];
      const editor = { ...line2("old\n"), empty: true };
      const f = makeFixture({
        activeEditor: editor,
        quickPickAnswers: [EXPLAIN],
        openClient: asking(calls),
      });
      f.deps.window.showInputBox = vi.fn(async () => {
        editor.text = "new\n";
        return "q";
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.quickAsk")();
      expect(calls[0]).toContain("new");
      expect(calls[0]).not.toContain("old");
    });

    test("a plain preset sends no edit instruction", async () => {
      const calls: string[] = [];
      const f = makeFixture({
        activeEditor: line2(),
        quickPickAnswers: [EXPLAIN],
        inputBoxAnswers: ["explain"],
        openClient: asking(calls),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.quickAsk")();
      expect(calls[0]).not.toContain("Reply with the replacement");
    });

    // The reply side: an edit preset's reply opens as a diff, any other reply
    // with code offers Show as diff. The open document is the file the editor
    // shows, unless `live` says it has since changed.
    function replying(o: {
      pick: typeof FIX | typeof EXPLAIN;
      reply: string;
      text?: string;
      scheme?: string;
      startLine?: number;
      live?: () => string;
    }) {
      const calls: string[] = [];
      const editor = {
        ...line2(o.text),
        ...(o.startLine === undefined ? {} : { startLine: o.startLine, endLine: o.startLine }),
        ...(o.scheme === undefined ? {} : { scheme: o.scheme }),
      };
      const f = makeFixture({
        activeEditor: editor,
        quickPickAnswers: [o.pick],
        inputBoxAnswers: ["q"],
        openClient: asking(calls, o.reply),
      });
      const live = { get: o.live ?? (() => editor.text) };
      f.deps.workspace.textDocuments = [
        {
          uri: { fsPath: "/p/a.ts", scheme: "file" },
          isDirty: false,
          getText: () => live.get(),
        },
      ];
      const diffs: Array<{ title: string; left: string; right: string; docsBefore: number }> = [];
      f.deps.openDiff = async (d) => {
        diffs.push({
          title: d.title,
          left: d.left,
          right: d.right,
          docsBefore: f.openedDocs.length,
        });
      };
      const offers = () => f.infoMessages.filter((m) => m.includes("this reply has code"));
      return { f, calls, editor, live, diffs, offers };
    }
    const run = async (f: ReturnType<typeof makeFixture>) => {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.quickAsk")();
    };

    test("an edit preset's reply opens the prose, then the diff", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```\nWhy." });
      await run(r.f);
      expect(r.f.openedDocs).toEqual([{ title: "Nimbus reply.md", content: "Why." }]);
      expect(r.diffs).toEqual([
        { title: "a.ts ↔ Nimbus quick ask", left: "a\nb\nc\n", right: "a\nB\nc\n", docsBefore: 1 },
      ]);
    });

    test("an edit reply with no prose says so in its one tab and opens the diff", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```" });
      await run(r.f);
      expect(r.f.openedDocs).toEqual([
        { title: "Nimbus reply.md", content: "The suggested change is open as a diff." },
      ]);
      expect(r.diffs).toHaveLength(1);
    });

    test("an edit reply with no code block opens text and says why", async () => {
      const r = replying({ pick: FIX, reply: "just words" });
      await run(r.f);
      expect(r.f.openedDocs.at(-1)).toEqual({ title: "Nimbus reply.md", content: "just words" });
      expect(r.f.warnMessages.some((m) => m.includes("no code block"))).toBe(true);
      expect(r.diffs).toEqual([]);
    });

    test("an edit preset on an untitled buffer opens text and says why", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```", scheme: "untitled" });
      await run(r.f);
      expect(r.f.warnMessages).toContain(noTargetNote("not-file"));
      expect(r.calls[0]).not.toContain("Reply with the replacement");
      expect(r.diffs).toEqual([]);
    });

    test("an edit preset on a truncated selection sends no instruction", async () => {
      const r = replying({
        pick: FIX,
        reply: "```\nB\n```",
        text: `${"x".repeat(60_000)}\n`, // exceeds QUICK_ASK_MAX_CONTEXT_CHARS (50_000)
        startLine: 0,
      });
      await run(r.f);
      expect(r.f.warnMessages).toContain(noTargetNote("truncated"));
      expect(r.calls[0]).not.toContain("Reply with the replacement");
      expect(r.diffs).toEqual([]);
    });

    test("an edit reply refuses the diff when the file changed while answering", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```", live: () => "a\nX\nc\n" });
      await run(r.f);
      expect(r.f.warnMessages.some((m) => m.includes("changed while Nimbus was answering"))).toBe(
        true,
      );
      expect(r.f.openedDocs.at(-1)?.content).toBe("```\nB\n```");
      expect(r.diffs).toEqual([]);
    });

    test("an edit made while the prose tab opens refuses the diff and keeps the reply", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```\nWhy." });
      // Stale from the moment the tab shows the prose.
      r.live.get = () => (r.f.openedDocs.at(-1)?.content === "Why." ? "a\nX\nc\n" : r.editor.text);
      await run(r.f);
      expect(r.diffs).toEqual([]);
      expect(r.f.warnMessages.some((m) => m.includes("changed while Nimbus was answering"))).toBe(
        true,
      );
      expect(r.f.openedDocs.at(-1)?.content).toBe("```\nB\n```\nWhy.");
    });

    test("a diff that fails to open leaves the whole reply as text", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```" });
      r.f.deps.openDiff = async () => {
        throw new Error("no diff today");
      };
      await run(r.f);
      expect(r.f.openedDocs.at(-1)?.content).toBe("```\nB\n```");
    });

    test("Show as diff is not offered over a file that changed while answering", async () => {
      const r = replying({
        pick: EXPLAIN,
        reply: "```\nB\n```",
        live: () => "a\nX\nc\n",
      });
      await run(r.f);
      await flush();
      expect(r.offers()).toEqual([]);
      expect(r.f.warnMessages.some((m) => m.includes("changed while Nimbus was answering"))).toBe(
        true,
      );
    });

    test("an edit made while the input box is open does not trip staleness", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```" });
      r.f.deps.window.showInputBox = vi.fn(async () => {
        r.editor.text = "a\nq\nc\n";
        return "q";
      });
      await run(r.f);
      expect(r.diffs).toEqual([expect.objectContaining({ left: "a\nq\nc\n", right: "a\nB\nc\n" })]);
    });

    test("a plain reply with code offers Show as diff and a click opens it", async () => {
      const r = replying({ pick: EXPLAIN, reply: "```\nB\n```\nWhy." });
      r.f.deps.window.showInformationMessage = vi.fn(async (m: string) => {
        r.f.infoMessages.push(m);
        return "Show as diff";
      }) as unknown as WindowApi["showInformationMessage"];
      await run(r.f);
      await flush();
      expect(r.offers()).toEqual([
        "Nimbus: this reply has code. Show it as a diff, assuming its first code block replaces the whole selection?",
      ]);
      expect(r.diffs).toEqual([expect.objectContaining({ right: "a\nB\nc\n" })]);
      expect(r.f.openedDocs).toEqual([{ title: "Nimbus reply.md", content: "```\nB\n```\nWhy." }]);
    });

    test("Show as diff never blocks the command", async () => {
      const r = replying({ pick: EXPLAIN, reply: "```\nB\n```" });
      const shown = vi.fn((_m: string) => new Promise<string | undefined>(() => undefined));
      r.f.deps.window.showInformationMessage =
        shown as unknown as WindowApi["showInformationMessage"];
      await run(r.f);
      expect(shown.mock.calls.some((c) => String(c[0]).includes("this reply has code"))).toBe(true);
    });

    test("Show as diff re-checks the file at the click", async () => {
      const r = replying({ pick: EXPLAIN, reply: "```\nB\n```" });
      const click = deferred<string | undefined>();
      r.f.deps.window.showInformationMessage = vi.fn((m: string) =>
        m.includes("this reply has code") ? click.promise : Promise.resolve(undefined),
      ) as unknown as WindowApi["showInformationMessage"];
      await run(r.f);
      r.live.get = () => "a\nX\nc\n";
      click.resolve("Show as diff");
      await flush();
      expect(r.f.warnMessages.some((m) => m.includes("changed while Nimbus was answering"))).toBe(
        true,
      );
      expect(r.diffs).toEqual([]);
    });

    test("an edit preset opens exactly one reply tab and one diff", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```\nWhy." });
      await run(r.f);
      expect(r.f.openedDocs.filter((d) => d.title === "Nimbus reply.md")).toHaveLength(1);
      expect(r.diffs).toHaveLength(1);
    });

    // Cancel pressed after `done` arrived, while its reply tab was still
    // opening: nothing past the stream may run — no diff and no offer.
    test.each([
      ["an edit preset", FIX],
      ["a plain preset", EXPLAIN],
    ])("a Cancel landing as %s's reply opens leaves no diff and no offer", async (_l, pick) => {
      const cancelSubscribers: Array<() => void> = [];
      const reply = "```\nB\n```\nWhy.";
      const f = makeFixture({
        activeEditor: line2(),
        quickPickAnswers: [pick],
        inputBoxAnswers: ["q"],
        cancelSubscribers,
        openClient: makeFakeClient({
          askStream: eventStream([{ type: "done", reply, sessionId: "s" }]),
        } as unknown as Partial<ClientLike>),
      });
      f.deps.workspace.textDocuments = [
        { uri: { fsPath: "/p/a.ts", scheme: "file" }, isDirty: false, getText: () => "a\nb\nc\n" },
      ];
      const base = f.deps.streamDocs;
      if (base === undefined) throw new Error("fixture has no streamDocs");
      f.deps.streamDocs = {
        writerFor: (title) => {
          const w = base.writerFor(title);
          return {
            ...w,
            open: async (initial: string) => {
              await w.open(initial);
              for (const cb of cancelSubscribers) cb();
            },
          };
        },
      };
      const diffs: unknown[] = [];
      f.deps.openDiff = async (d) => {
        diffs.push(d);
      };
      await run(f);
      await flush();
      expect(diffs).toEqual([]);
      expect(f.infoMessages.filter((m) => m.includes("this reply has code"))).toEqual([]);
      expect(f.openedDocs).toEqual([
        { title: "Nimbus reply.md", content: `${reply}\n\n— stopped —` },
      ]);
    });

    // Cancel pressed on the progress notification after the first token: the
    // tab keeps what came and says it stopped; no diff, no offer, and the
    // stream is told both ways (abort AND cancel(), since the client listens on
    // the signal only once its stream id is known).
    test.each([
      ["an edit preset", FIX],
      ["a plain preset", EXPLAIN],
    ])("a cancel on %s opens no diff and makes no offer", async (_label, pick) => {
      const cancelSubscribers: Array<() => void> = [];
      const askStream = eventStream(
        [
          { type: "token", text: "```\nB\n```" },
          { type: "done", reply: "```\nB\n```", sessionId: "s" },
        ],
        (i) => {
          if (i === 1) for (const cb of cancelSubscribers) cb();
        },
      );
      const f = makeFixture({
        activeEditor: line2(),
        quickPickAnswers: [pick],
        inputBoxAnswers: ["q"],
        cancelSubscribers,
        openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
      });
      f.deps.workspace.textDocuments = [
        { uri: { fsPath: "/p/a.ts", scheme: "file" }, isDirty: false, getText: () => "a\nb\nc\n" },
      ];
      const diffs: unknown[] = [];
      f.deps.openDiff = async (d) => {
        diffs.push(d);
      };
      await run(f);
      await flush();
      expect(diffs).toEqual([]);
      expect(f.infoMessages.filter((m) => m.includes("this reply has code"))).toEqual([]);
      expect(f.openedDocs).toEqual([
        { title: "Nimbus reply.md", content: "```\nB\n```\n\n— stopped —" },
      ]);
      expect(askStream.handles[0]?.cancel).toHaveBeenCalledTimes(1);
      const options = askStream.mock.calls[0]?.[1] as { signal?: AbortSignal } | undefined;
      expect(options?.signal?.aborted).toBe(true);
      expect(f.errorMessages).toEqual([]);
    });

    test("a plain reply with no code makes no offer", async () => {
      const r = replying({ pick: EXPLAIN, reply: "words" });
      await run(r.f);
      await flush();
      expect(r.offers()).toEqual([]);
    });

    test("an untitled document never offers Show as diff", async () => {
      const r = replying({ pick: EXPLAIN, reply: "```\nB\n```", scheme: "untitled" });
      await run(r.f);
      await flush();
      expect(r.offers()).toEqual([]);
    });
  });
});
