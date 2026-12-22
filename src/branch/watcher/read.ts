// The reads behind one tick: the branch's pull request, its CI run and its review threads.

import type {
  ItemsResolveRefParams,
  ItemsResolveRefResult,
  ItemsReviewsResult,
  RefCandidate,
} from "@nimbus-dev/client";
import { type CiQueryLike, chooseRun } from "../ci.js";
import { readPrDraft } from "../draft.js";
import type { ForgeRepo } from "../remote.js";
import type { BranchReviews, BranchRun } from "../state.js";
import { buildThreads } from "../threads.js";
import { errorText } from "./errors.js";

/** Structural: the real `NimbusClient` satisfies it. */
export interface BranchClientLike extends CiQueryLike {
  itemsResolveRef(p: ItemsResolveRefParams): Promise<ItemsResolveRefResult>;
  itemsReviews(id: string): Promise<ItemsReviewsResult>;
}

export interface Fetched {
  readonly pr: RefCandidate | undefined;
  readonly prDraft: boolean | undefined;
  readonly run: BranchRun | undefined;
  readonly reviews: BranchReviews | undefined;
}

export interface BranchReader {
  /** `current` answers whether the tick asking is still the newest one. */
  fetch(
    client: BranchClientLike,
    branch: string,
    forge: ForgeRepo,
    current: () => boolean,
  ): Promise<Fetched>;
  /** Drops what is remembered from the old connection. */
  forget(): void;
}

// Read on every tick with a PR: review comments are separate child items in
// the index, so a new comment need not touch the PR row's modified_at — a
// cache keyed on it would leave the threads stale.
async function loadReviews(
  client: BranchClientLike,
  pr: RefCandidate,
): Promise<BranchReviews | undefined> {
  const res = await client.itemsReviews(pr.id);
  if (!res.found) return undefined;
  return {
    reviews: res.reviews,
    reviewsTruncated: res.reviewsTruncated,
    threads: buildThreads(res.comments),
    truncated: res.truncated,
  };
}

export function createBranchReader(log: { debug(m: string): void }): BranchReader {
  // One entry: there is one current PR at a time. Converting a draft to ready
  // updates the PR, so a changed modified_at reads again.
  let draftCache: { id: string; modifiedAt: number; value: boolean | undefined } | undefined;

  // Its own failure is not the tick's: logged, unknown for this tick, and not
  // cached, so the next tick asks again.
  async function draftOf(
    client: BranchClientLike,
    pr: RefCandidate | undefined,
    forge: ForgeRepo,
    current: () => boolean,
  ): Promise<boolean | undefined> {
    if (pr === undefined || forge.service !== "github") return undefined;
    if (draftCache?.id === pr.id && draftCache.modifiedAt === pr.modified_at) {
      return draftCache.value;
    }
    try {
      const value = await readPrDraft(client, pr);
      // A tick that reset() (or a newer tick) superseded must not refill the
      // cache — its read may even have started after the reset, on the old
      // connection.
      if (current()) draftCache = { id: pr.id, modifiedAt: pr.modified_at, value };
      return value;
    } catch (e) {
      log.debug(`Branch: draft read failed: ${errorText(e)}`);
      return undefined;
    }
  }

  return {
    async fetch(client, branch, forge, current) {
      const [prRes, runRes] = await Promise.all([
        client.itemsResolveRef({ branch, repo: forge.repo, service: forge.service, type: "pr" }),
        client.itemsResolveRef({ branch, repo: forge.repo, type: "ci_run" }),
      ]);
      const pr = prRes.found ? prRes.match : undefined;
      const [run, reviews, prDraft] = await Promise.all([
        runRes.found ? chooseRun(client, runRes.candidates) : undefined,
        pr === undefined ? undefined : loadReviews(client, pr),
        draftOf(client, pr, forge, current),
      ]);
      return { pr, prDraft, run, reviews };
    },
    forget() {
      draftCache = undefined;
    },
  };
}
