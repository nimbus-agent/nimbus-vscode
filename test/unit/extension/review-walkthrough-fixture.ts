// The branch's pull request with review comments on it, and what the walkthrough tests read off the
// Your branch view.
import { join } from "node:path";
import type { ReviewEntry } from "@nimbus-dev/client";
import type { vi } from "vitest";
import { branchClient, ROOT, type watchBranch } from "./branch-wiring-fixture.js";
import type { ClientLike } from "./fake-gateway-client.js";

export const REVIEWED_FILE = join(ROOT, "src", "a.ts");
export const PR_URL = "https://github.com/acme/widgets/pull/1";

export function comment(
  id: string,
  path: string | null,
  line: number | null,
  over: Partial<ReviewEntry> = {},
): ReviewEntry {
  return {
    id,
    authorId: null,
    authorName: "Ada",
    state: null,
    kind: null,
    path,
    line,
    inReplyTo: null,
    body: `body of ${id}`,
    url: `${PR_URL}#discussion_${id}`,
    modifiedAt: 1_000,
    ...over,
  };
}

// branchClient's Gateway, plus review comments on its PR (whose url is
// `prUrl`) and a blame peek that records what it was asked.
export function reviewClient(
  comments: ReviewEntry[],
  opts: { prUrl?: string | null; agentsWhyPeek?: ReturnType<typeof vi.fn> } = {},
): () => Promise<ClientLike> {
  const base = branchClient({ conclusion: "success", resolveCalls: 0 });
  const prUrl = opts.prUrl === undefined ? PR_URL : opts.prUrl;
  return async () => {
    const c = (await base()) as unknown as Record<string, unknown>;
    const resolve = c["itemsResolveRef"] as (p: {
      type: string;
    }) => Promise<{ found: true; match: Record<string, unknown> }>;
    c["itemsResolveRef"] = async (p: { type: string }) => {
      const r = await resolve(p);
      if (p.type !== "pr") return r;
      const match = { ...r.match, url: prUrl };
      return { found: true, match, candidates: [match] };
    };
    c["itemsReviews"] = async () => ({
      found: true,
      pr: { id: "github:pr-1", service: "github", title: "Add widgets", url: prUrl },
      reviews: [],
      reviewsTruncated: false,
      comments,
      truncated: false,
    });
    if (opts.agentsWhyPeek !== undefined) c["agentsWhyPeek"] = opts.agentsWhyPeek;
    return c as unknown as ClientLike;
  };
}

export const TWO = [comment("c1", "src/a.ts", 3), comment("c2", "src/b.ts", 5)];

export async function rootRows(
  f: ReturnType<typeof watchBranch>["f"],
): Promise<Array<{ label: string }>> {
  const provider = f.treeProviders.get("nimbus.branchView");
  if (provider === undefined) throw new Error("branch view not registered");
  return (await provider.getChildren(undefined)) as Array<{ label: string }>;
}

export async function commentsLabel(
  f: ReturnType<typeof watchBranch>["f"],
): Promise<string | undefined> {
  return (await rootRows(f)).find((r) => r.label.startsWith("Comments"))?.label;
}

export const contextFlags = (f: ReturnType<typeof watchBranch>["f"], key: string): unknown[] =>
  (f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => c[0] === "setContext" && c[1] === key)
    .map((c) => c[2]);
