// The pre-review command: reads its target from the branch watcher (never from
// a tree row), asks the Gateway's local index to pre-review that pull request,
// and opens the result. Over injected deps; no `vscode`. Reaches no model, so
// it sits outside the pre-flight gate.

import {
  jsonRpcErrorCode,
  PREREVIEW_REPO_NOT_INDEXED,
  type PrreviewRunParams,
  type PrreviewRunResult,
} from "@nimbus-dev/client";
import { DRAFT_PREREVIEW_VERSION, type VersionReader } from "../gateway-version.js";
import { errMsg } from "../logging.js";
import { oneLine } from "../markdown-text.js";
import {
  isMethodNotFound,
  rpcDataToken,
  rpcErrorToken,
  type UnsupportedLatch,
} from "../rpc-errors.js";
import { GitVerbMissing } from "../scm/git-types.js";
import { type DraftSourceDeps, prepareDraft } from "./draft-prereview.js";
import { prereviewTarget, prereviewTitle, renderPrereview } from "./prereview.js";
import { idleText } from "./rows.js";
import type { BranchState } from "./state.js";

const METHOD = "prreview.run";
const SYNC = "Sync Branch Now";
const THIS_BRANCH = "Pre-review This Branch";
const RETRY = "Retry";
const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const CHANGED = "Nimbus: the branch changed while reading — try again.";
const TOO_OLD =
  "This Gateway can pre-review only an indexed pull request — update the Nimbus Gateway.";
const MAX_TICKS = 3;

interface PreReviewClient extends VersionReader {
  prreviewRun(p: PrreviewRunParams): Promise<PrreviewRunResult>;
}

type Ready = Extract<BranchState, { kind: "ready" }>;

export interface PreReviewDeps extends DraftSourceDeps {
  client(): PreReviewClient | undefined;
  atLeast(client: VersionReader, floor: string): Promise<boolean>;
  watcher: { tick(): Promise<void>; fresh(): BranchState | undefined };
  latch: UnsupportedLatch;
  withProgress<T>(title: string, body: () => Promise<T>): Promise<T>;
  open(title: string, content: string): Promise<void>;
  info(msg: string, ...items: string[]): Thenable<string | undefined>;
  error(msg: string, ...items: string[]): Thenable<string | undefined>;
  syncNow(): Promise<void>;
  now(): number;
  safeUrl(u: string): string | undefined;
}

/** Pre-reviews the current branch's pull request. Takes no row: it reads the watcher. */
export async function runPreReview(deps: PreReviewDeps): Promise<void> {
  if (deps.client() === undefined) {
    void deps.info(NOT_CONNECTED);
    return;
  }
  const latched = deps.latch.get(METHOD);
  if (latched !== undefined) {
    void deps.error(latched);
    return;
  }
  // A command run just after start-up or a branch switch must see the new
  // branch. A tick superseded by a further switch resolves without publishing,
  // so only a state read for the branch current now is used — never the last.
  let state: BranchState | undefined;
  for (let i = 0; i < MAX_TICKS && state === undefined; i++) {
    await deps.watcher.tick();
    state = deps.watcher.fresh();
  }
  const client = deps.client();
  if (client === undefined) {
    void deps.info(NOT_CONNECTED);
    return;
  }
  if (state === undefined) {
    void deps.info(CHANGED);
    return;
  }
  if (state.kind === "idle") {
    if (state.reason.kind === "disconnected") {
      void deps.info(NOT_CONNECTED);
      return;
    }
    void deps.info(oneLine(`Nimbus: no branch to pre-review — ${idleText(state.reason)}.`));
    return;
  }
  const target = prereviewTarget(state.pr);
  if (target.kind === "no-pr") {
    await offerWithoutPr(deps, client, state);
    return;
  }
  if (target.kind === "no-url") {
    void deps.info("The indexed pull request has no usable URL.");
    return;
  }
  const number = state.pr?.number;
  const title = number === undefined ? "Pre-reviewing…" : `Pre-reviewing #${number}…`;
  try {
    const result = await deps.withProgress(title, () => client.prreviewRun({ url: target.url }));
    await deps.open(
      prereviewTitle(result.brief),
      renderPrereview(result.brief, deps.now(), deps.safeUrl),
    );
  } catch (e) {
    await reportFailure(e, deps, {
      invalid: async (reason) => {
        await offerSync(
          deps,
          `The Gateway couldn't find this pull request in its index: ${reason}`,
        );
      },
      retry: () => runPreReview(deps),
    });
  }
}

async function offerSync(deps: PreReviewDeps, message: string): Promise<void> {
  const choice = await deps.error(message, SYNC);
  if (choice === SYNC) await deps.syncNow();
}

/** No indexed pull request: a sync may find one, and a newer Gateway can read the branch itself. */
async function offerWithoutPr(
  deps: PreReviewDeps,
  client: PreReviewClient,
  state: Ready,
): Promise<void> {
  const canDraft = await deps.atLeast(client, DRAFT_PREREVIEW_VERSION);
  const head = `No pull request is indexed for \`${state.branch}\` yet.`;
  const choice = canDraft
    ? await deps.info(
        oneLine(`${head} Pre-review its committed changes now, or sync if one is already open.`),
        THIS_BRANCH,
        SYNC,
      )
    : await deps.info(
        oneLine(`${head} Pre-review needs the pull request to be open and synced.`),
        SYNC,
      );
  if (choice === SYNC) await deps.syncNow();
  if (choice === THIS_BRANCH) await preReviewBranch(deps, state);
}

async function preReviewBranch(deps: PreReviewDeps, state: Ready): Promise<void> {
  try {
    const read = await prepareDraft(deps, state);
    if (read === undefined) return;
    const done = await deps.withProgress("Pre-reviewing your branch…", async () => {
      const ready = await read();
      if (ready === undefined) return undefined;
      // Resolved after the pick and the git reads: a reconnect may have happened.
      const client = deps.client();
      if (client === undefined) {
        void deps.info(NOT_CONNECTED);
        return undefined;
      }
      if (!(await deps.atLeast(client, DRAFT_PREREVIEW_VERSION))) {
        void deps.error(TOO_OLD);
        return undefined;
      }
      const { brief } = await client.prreviewRun({ draft: ready.draft });
      return { brief, note: ready.note };
    });
    if (done === undefined) return;
    await deps.open(
      prereviewTitle(done.brief),
      renderPrereview(done.brief, deps.now(), deps.safeUrl, done.note),
    );
  } catch (e) {
    if (e instanceof GitVerbMissing) {
      void deps.error("Nimbus: this needs a newer VS Code Git extension.");
      return;
    }
    await reportFailure(e, deps, {
      invalid: (reason) => reportDraftRefused(deps, e, reason),
      retry: () => preReviewBranch(deps, state),
    });
  }
}

async function reportDraftRefused(deps: PreReviewDeps, e: unknown, reason: string): Promise<void> {
  if (rpcDataToken(e) === PREREVIEW_REPO_NOT_INDEXED) {
    await offerSync(
      deps,
      "No pull request of this repository is in the local index, so there is no history to compare your branch with.",
    );
    return;
  }
  void deps.error(`The Gateway could not pre-review this branch: ${reason}`);
}

async function reportFailure(
  e: unknown,
  deps: PreReviewDeps,
  on: { invalid(reason: string): Promise<void>; retry(): Promise<void> },
): Promise<void> {
  const code = jsonRpcErrorCode(e);
  const message = oneLine(errMsg(e));
  if (code === -32602) {
    await on.invalid(message);
    return;
  }
  if (code === -32000 && rpcErrorToken(e) === "ERR_PREREVIEW_FORBIDDEN_CLIENT") {
    const text =
      "This Gateway does not serve pre-review to the editor — update the Nimbus Gateway.";
    deps.latch.set(METHOD, text);
    void deps.error(text);
    return;
  }
  if (isMethodNotFound(e)) {
    const text = "This Gateway has no pre-review.";
    deps.latch.set(METHOD, text);
    void deps.error(text);
    return;
  }
  const choice = await deps.error(message, RETRY);
  if (choice === RETRY) await on.retry();
}
