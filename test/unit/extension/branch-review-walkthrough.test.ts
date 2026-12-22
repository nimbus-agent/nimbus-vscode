// The review walkthrough: stepping through threads, marking them, and acting on one.

import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { env } from "vscode";
import { activateWithDeps } from "../../../src/extension.js";
import { Hover, languages as stubLanguages } from "../vscode-stub.js";
import { cmd, makeFixture, teardown } from "./activation-fixture.js";
import { ROOT, settle, watchBranch } from "./branch-wiring-fixture.js";
import type { ClientLike } from "./fake-gateway-client.js";
import {
  comment,
  commentsLabel,
  contextFlags,
  PR_URL,
  REVIEWED_FILE,
  reviewClient,
  TWO,
} from "./review-walkthrough-fixture.js";

describe("Your branch wiring", () => {
  describe("the review walkthrough", () => {
    test("Next Review Comment reveals the first thread through the presenter and refreshes the view", async () => {
      const { f, presenter } = watchBranch({ client: reviewClient(TWO) });
      await settle();
      const provider = f.treeProviders.get("nimbus.branchView") as unknown as {
        onDidChangeTreeData(l: () => void): unknown;
      };
      let refreshed = 0;
      provider.onDidChangeTreeData(() => {
        refreshed += 1;
      });
      await cmd(f, "nimbus.branch.nextComment")();
      expect(presenter.reveal).toHaveBeenCalledWith(REVIEWED_FILE, 3);
      expect(presenter.showHover).toHaveBeenCalledTimes(1);
      expect(refreshed).toBeGreaterThan(0);
    });

    test("Go to Review Comment steps to the thread named by its key", async () => {
      const { f, presenter } = watchBranch({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.goToComment")("c2");
      expect(presenter.reveal).toHaveBeenCalledWith(join(ROOT, "src", "b.ts"), 5);
    });

    test("Mark Handled with no argument marks the active step", async () => {
      const { f } = watchBranch({ client: reviewClient(TWO) });
      await settle();
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
      await cmd(f, "nimbus.branch.nextComment")();
      await cmd(f, "nimbus.branch.markHandled")();
      expect(await commentsLabel(f)).toBe("Comments (1 of 2 left)");
      await cmd(f, "nimbus.branch.markUnhandled")();
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
    });

    test("Mark Handled from a row marks that row's thread, stored with its entry ids", async () => {
      const { f } = watchBranch({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.markHandled")({ label: "L5", payload: { key: "c2" } });
      expect(await commentsLabel(f)).toBe("Comments (1 of 2 left)");
      const stored = f.ctx.workspaceState.get<Record<string, unknown>>(
        "nimbus.branch.handled:github:github:pr-1",
      );
      // The thread's lastActivityAt and entry ids as of the snapshot acted on.
      expect(stored).toEqual({ c2: { at: 1_000, ids: ["c2"] } });
    });

    test("a reply that lands between the card rendering and the click stays unseen", async () => {
      const comments = [...TWO];
      const { f, hover } = watchBranch({ client: reviewClient(comments) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      expect(hover.card?.(REVIEWED_FILE, 2)).toBeDefined();
      // The reply is indexed after the card was drawn, before the click.
      comments.push(comment("r1", "src/a.ts", 3, { inReplyTo: "c1", modifiedAt: 1 }));
      await cmd(f, "nimbus.refreshBranch")();
      await settle();
      await cmd(f, "nimbus.branch.markHandled")("c1");
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
    });

    test("Mark Handled from the palette marks the newer of the card's and the tree's views", async () => {
      const comments = [...TWO];
      const { f, hover } = watchBranch({ client: reviewClient(comments) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      expect(hover.card?.(REVIEWED_FILE, 2)).toBeDefined();
      // A reply lands after the card was drawn; the tree re-renders with it.
      comments.push(comment("r1", "src/a.ts", 3, { inReplyTo: "c1", modifiedAt: 2_000 }));
      await cmd(f, "nimbus.refreshBranch")();
      await settle();
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
      await cmd(f, "nimbus.branch.markHandled")();
      expect(await commentsLabel(f)).toBe("Comments (1 of 2 left)");
    });

    test("Mark Unhandled works on a thread no surface has shown", async () => {
      const { f } = watchBranch({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.markHandled")({ label: "L5", payload: { key: "c2" } });
      expect(await commentsLabel(f)).toBe("Comments (1 of 2 left)");
      await cmd(f, "nimbus.branch.markUnhandled")({ label: "L5", payload: { key: "c2" } });
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
    });

    test("a reply indexed late with an OLDER timestamp still re-opens the thread", async () => {
      const comments = [...TWO];
      const { f } = watchBranch({ client: reviewClient(comments) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      await cmd(f, "nimbus.branch.markHandled")("c1");
      expect(await commentsLabel(f)).toBe("Comments (1 of 2 left)");
      comments.push(comment("r1", "src/a.ts", 3, { inReplyTo: "c1", modifiedAt: 1 }));
      await cmd(f, "nimbus.refreshBranch")();
      await settle();
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
    });

    test("a reply indexed after the mark re-opens the thread even when it is older than now", async () => {
      const comments = [...TWO];
      const { f, hover } = watchBranch({ client: reviewClient(comments) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      await cmd(f, "nimbus.branch.markHandled")("c1");
      expect(await commentsLabel(f)).toBe("Comments (1 of 2 left)");
      // Posted before the user marked (modifiedAt is long past), indexed after.
      comments.push(comment("r1", "src/a.ts", 3, { inReplyTo: "c1", modifiedAt: 1_001 }));
      await cmd(f, "nimbus.refreshBranch")();
      await settle();
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
      const card = hover.card?.(REVIEWED_FILE, 2) as { text: string[] } | undefined;
      expect(card?.text).toContain("New reply since you handled it.");
    });

    test("Mark Handled from the hover re-shows the hover while the step is still on that thread", async () => {
      const { f, presenter } = watchBranch({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      presenter.showHover.mockClear();
      await cmd(f, "nimbus.branch.markHandled")("c1");
      expect(presenter.showHover).toHaveBeenCalledTimes(1);
      // A thread other than the active step's: nothing to re-show.
      await cmd(f, "nimbus.branch.markHandled")("c2");
      expect(presenter.showHover).toHaveBeenCalledTimes(1);
    });

    test("Mark Handled with nothing selected says how to select one", async () => {
      const { f } = watchBranch({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.markHandled")();
      expect(f.infoMessages).toContain(
        "Nimbus: no review thread selected — step to one with Next Review Comment.",
      );
    });

    test("Draft reply and Suggest a fix are wired to the gate under the review kind", async () => {
      const agentInvoke = vi.fn(async () => ({ reply: "Thanks — renamed." }));
      const base = reviewClient(TWO);
      const { f } = watchBranch({
        client: async () => ({ ...(await base()), agentInvoke }) as unknown as ClientLike,
      });
      const warn = f.deps.window.showWarningMessage as unknown as ReturnType<typeof vi.fn>;
      await settle();
      await cmd(f, "nimbus.branch.draftReply")("c1");
      expect(agentInvoke).toHaveBeenCalledTimes(1);
      const asked = warn.mock.calls.find((c) => c.includes("Always send Review Actions here"));
      expect(asked, "the gate prompted with the review kind's skip").toBeDefined();
      // Suggest a fix is registered against the same review commands: a key a
      // refresh removed is refused as gone, with nothing sent.
      await cmd(f, "nimbus.branch.suggestFix")("no-such-thread");
      expect(f.infoMessages).toContain("Nimbus: that review thread is no longer on this branch.");
    });

    test("Draft reply / Suggest a fix with nothing selected say how to select one", async () => {
      const { f } = watchBranch({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.draftReply")();
      await cmd(f, "nimbus.branch.suggestFix")();
      expect(
        f.infoMessages.filter((m) => m.startsWith("Nimbus: no review thread selected")),
      ).toHaveLength(2);
    });

    test("an unknown key or a non-key argument marks nothing, and never falls back to the active step", async () => {
      const { f } = watchBranch({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      await cmd(f, "nimbus.branch.markHandled")("no-such-thread");
      await cmd(f, "nimbus.branch.markHandled")(42);
      await cmd(f, "nimbus.branch.markHandled")({ payload: { key: 7 } });
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
      expect(f.infoMessages.some((m) => m.startsWith("Nimbus: no review thread selected"))).toBe(
        false,
      );
    });

    test("Open on Forge opens the comment's URL, falls back to the PR's, and refuses a non-http(s) one", async () => {
      const open = vi.spyOn(env, "openExternal");
      try {
        const { f } = watchBranch({
          client: reviewClient([
            comment("c1", "src/a.ts", 3),
            comment("c2", "src/b.ts", 5, { url: null }),
          ]),
        });
        await settle();
        await cmd(f, "nimbus.branch.openOnForge")("c1");
        await cmd(f, "nimbus.branch.openOnForge")({ payload: { key: "c2" } });
        expect(open.mock.calls.map((c) => String(c[0]))).toEqual([
          `${PR_URL}#discussion_c1`,
          PR_URL,
        ]);
        teardown(f);

        open.mockClear();
        const bad = watchBranch({
          client: reviewClient([comment("c1", "src/a.ts", 3, { url: "javascript:alert(1)" })], {
            prUrl: null,
          }),
        });
        await settle();
        await cmd(bad.f, "nimbus.branch.openOnForge")("c1");
        expect(open).not.toHaveBeenCalled();
        expect(bad.f.warnMessages).toContain("Nimbus: refused to open a link that isn't http(s).");
      } finally {
        open.mockRestore();
      }
    });

    test("Open on Forge with no link at all says so", async () => {
      const open = vi.spyOn(env, "openExternal");
      try {
        const { f } = watchBranch({
          client: reviewClient([comment("c1", "src/a.ts", 3, { url: null })], { prUrl: null }),
        });
        await settle();
        await cmd(f, "nimbus.branch.openOnForge")("c1");
        expect(open).not.toHaveBeenCalled();
        expect(f.infoMessages).toContain("Nimbus: this thread has no link to open.");
        expect(f.warnMessages).not.toContain("Nimbus: refused to open a link that isn't http(s).");
      } finally {
        open.mockRestore();
      }
    });

    test("Mark Handled or Unhandled once the branch is no longer ready says no thread is selected", async () => {
      const fresh = makeFixture({ openClient: reviewClient(TWO) });
      fresh.deps.git = async () => undefined;
      activateWithDeps(fresh.ctx, fresh.deps);
      await settle();
      await cmd(fresh, "nimbus.branch.markHandled")("c1");
      await cmd(fresh, "nimbus.branch.markUnhandled")({ payload: { key: "c1" } });
      expect(
        fresh.infoMessages.filter((m) => m.startsWith("Nimbus: no review thread selected")),
      ).toHaveLength(2);
      teardown(fresh);
    });

    test("a persisted Show Handled sets its context key at activation, and the toggle persists", async () => {
      const { f } = watchBranch({ client: reviewClient(TWO), showHandled: true });
      expect(contextFlags(f, "nimbus.branch.showingHandled")).toEqual([true]);
      await cmd(f, "nimbus.branch.hideHandled")();
      expect(contextFlags(f, "nimbus.branch.showingHandled").at(-1)).toBe(false);
      expect(f.ctx.workspaceState.get("nimbus.branch.showHandled")).toBe(false);
      await cmd(f, "nimbus.branch.showHandled")();
      expect(contextFlags(f, "nimbus.branch.showingHandled").at(-1)).toBe(true);
      expect(f.ctx.workspaceState.get("nimbus.branch.showHandled")).toBe(true);

      const fresh = watchBranch({ client: reviewClient(TWO) });
      expect(contextFlags(fresh.f, "nimbus.branch.showingHandled")).toEqual([false]);
    });

    test("a branch switch clears the step from the editor", async () => {
      const { f, repo, presenter } = watchBranch({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      presenter.clear.mockClear();
      repo.setBranch("feat/y");
      repo.fire();
      await settle();
      expect(presenter.clear).toHaveBeenCalled();
    });

    test("a staged-only change to the thread's file marks the line as possibly moved", async () => {
      const { f, repo, hover } = watchBranch({ client: reviewClient(TWO) });
      await settle();
      repo.setStaged(["src/a.ts"]);
      await cmd(f, "nimbus.branch.nextComment")();
      const card = hover.card?.(REVIEWED_FILE, 2) as { text: string[] } | undefined;
      expect(card?.text).toContain("Line is from the PR's version; it may have moved.");
    });

    test("the blame hover yields on the active step's line only, and answers again after a branch switch", async () => {
      const agentsWhyPeek = vi.fn(async () => ({
        subject: null,
        author: "Ada",
        authorEmail: null,
        commitSha: "abcdef1234567",
        committedAt: null,
        commitSubject: "fix: clear the retry loop",
        pr: null,
        ticket: null,
        hasMore: false,
      }));
      const { f, repo } = watchBranch({ client: reviewClient(TWO, { agentsWhyPeek }) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      const blame = stubLanguages.lastHoverProvider;
      if (blame === undefined) throw new Error("no blame hover registered");
      const doc = { uri: { fsPath: REVIEWED_FILE, toString: () => `file://${REVIEWED_FILE}` } };
      const live = { isCancellationRequested: false };
      const ask = async (line: number): Promise<unknown> => {
        vi.useFakeTimers();
        try {
          const pending = blame.provideHover(doc, { line }, live);
          await vi.advanceTimersByTimeAsync(150);
          return await pending;
        } finally {
          vi.useRealTimers();
        }
      };

      expect(await ask(2)).toBeUndefined();
      expect(agentsWhyPeek).not.toHaveBeenCalled();
      expect(await ask(3)).toBeInstanceOf(Hover);
      expect(agentsWhyPeek).toHaveBeenCalledTimes(1);

      repo.setBranch("feat/y");
      repo.fire();
      await settle();
      expect(await ask(2)).toBeInstanceOf(Hover);
      expect(agentsWhyPeek).toHaveBeenCalledTimes(2);
    });
  });
});
