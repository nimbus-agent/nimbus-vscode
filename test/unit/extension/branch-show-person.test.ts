// Show Person from a reviewer row of the Your branch view.

import type { ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import { cmd, teardown } from "./activation-fixture.js";
import { branchClient, settle, watchBranch } from "./branch-wiring-fixture.js";
import type { ClientLike } from "./fake-gateway-client.js";

describe("Your branch wiring", () => {
  // Show Person from a reviewer row: the row resolves only through the view's
  // map of its last load, the person is read through the shared cache, and a
  // reconnect clears the cache, the registry and the map together.
  describe("Show Person from a reviewer row", () => {
    const PR_URL = "https://github.com/acme/widgets/pull/1";
    const REVIEW: ReviewEntry = {
      id: "r1",
      authorId: "p_ada",
      authorName: "Ada",
      state: "approved",
      kind: null,
      path: null,
      line: null,
      inReplyTo: null,
      body: null,
      url: `${PR_URL}#pullrequestreview-1`,
      modifiedAt: 1_000,
    };
    const PERSON = {
      id: "p_ada",
      displayName: "Ada",
      canonicalEmail: null,
      githubLogin: "ada",
      gitlabLogin: null,
      slackHandle: null,
      jiraAccountId: null,
      linearMemberId: null,
      notionUserId: null,
      bitbucketUuid: null,
      microsoftUserId: null,
      discordUserId: null,
      linked: false,
      itemCount: 3,
      metadata: {},
    };

    function peopleClient(peopleGet: ReturnType<typeof vi.fn>): () => Promise<ClientLike> {
      const base = branchClient({ conclusion: "success", resolveCalls: 0 });
      return async () => {
        const c = (await base()) as unknown as Record<string, unknown>;
        c["itemsReviews"] = async () => ({
          found: true,
          pr: { id: "github:pr-1", service: "github", title: "Add widgets", url: PR_URL },
          reviews: [REVIEW],
          reviewsTruncated: false,
          comments: [],
          truncated: false,
        });
        c["peopleGet"] = peopleGet;
        return c as unknown as ClientLike;
      };
    }

    async function reviewerRow(f: ReturnType<typeof watchBranch>["f"]): Promise<{ id?: string }> {
      const provider = f.treeProviders.get("nimbus.branchView");
      if (provider === undefined) throw new Error("branch view not registered");
      const roots = (await provider.getChildren(undefined)) as Array<{ label: string }>;
      const group = roots.find((r) => r.label.startsWith("Reviews"));
      if (group === undefined) throw new Error("no Reviews group");
      const rows = (await provider.getChildren(group)) as Array<{
        id?: string;
        contextValue?: string;
      }>;
      const row = rows.find((r) => r.contextValue === "nimbus.branch.reviewer");
      if (row === undefined) throw new Error("no reviewer row");
      return row;
    }

    const quickPick = (f: ReturnType<typeof watchBranch>["f"]) =>
      f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;

    test("a row reads its own person once; a reconnect clears the cache and retires the old row", async () => {
      const peopleGet = vi.fn(async () => PERSON);
      const { f } = watchBranch({ client: peopleClient(peopleGet) });
      try {
        await settle();
        const first = await reviewerRow(f);
        expect(first.id).toMatch(/^nimbus\.branch\.reviewer:\d+:r1$/);
        await cmd(f, "nimbus.showPerson")(first);
        expect(peopleGet).toHaveBeenCalledTimes(1);
        expect(peopleGet).toHaveBeenCalledWith("p_ada");
        expect(f.openedDocs.at(-1)?.title).toBe("Person — Ada.md");
        // Within 10 minutes the cache answers.
        await cmd(f, "nimbus.showPerson")(first);
        expect(peopleGet).toHaveBeenCalledTimes(1);
        expect(quickPick(f)).not.toHaveBeenCalled();

        await cmd(f, "nimbus.reconnect")();
        await settle();
        const second = await reviewerRow(f);
        expect(second.id).not.toBe(first.id);
        await cmd(f, "nimbus.showPerson")(second);
        // The cache was cleared on reconnect: the new load's row reads again.
        expect(peopleGet).toHaveBeenCalledTimes(2);

        // The old row object — the same review, an earlier generation — is no
        // longer known to the view: it falls back to the pick and sends nothing.
        await cmd(f, "nimbus.showPerson")(first);
        expect(quickPick(f)).toHaveBeenCalledTimes(1);
        const items = (quickPick(f).mock.calls[0]?.[0] ?? []) as Array<{ label: string }>;
        const labels = items.map((i) => i.label);
        expect(labels).toEqual([
          "$(search) Search everyone in the index…",
          "Reviewers on this branch's pull request",
          "Ada",
        ]);
        expect(peopleGet).toHaveBeenCalledTimes(2);
      } finally {
        teardown(f);
      }
    });

    test("after a reconnect with no view reload, the palette knows no one", async () => {
      const peopleGet = vi.fn(async () => PERSON);
      const { f } = watchBranch({ client: peopleClient(peopleGet) });
      try {
        await settle();
        await reviewerRow(f); // the load hands Ada to the registry
        await cmd(f, "nimbus.reconnect")();
        await settle();
        await cmd(f, "nimbus.showPerson")();
        expect(f.deps.window.showInputBox).toHaveBeenCalledTimes(1);
        expect(quickPick(f)).not.toHaveBeenCalled();
        expect(peopleGet).not.toHaveBeenCalled();
      } finally {
        teardown(f);
      }
    });
  });
});
