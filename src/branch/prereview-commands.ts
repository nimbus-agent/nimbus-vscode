// The pre-review command: reads its target from the branch watcher (never from
// a tree row), asks the Gateway's local index to pre-review that pull request,
// and opens the result. Over injected deps; no `vscode`. Reaches no model, so
// it sits outside the pre-flight gate.

import {
  jsonRpcErrorCode,
  type PrreviewRunParams,
  type PrreviewRunResult,
} from "@nimbus-dev/client";
import { errMsg } from "../logging.js";
import { oneLine } from "../markdown-text.js";
import { isMethodNotFound, rpcErrorToken, type UnsupportedLatch } from "../rpc-errors.js";
import { prereviewTarget, prereviewTitle, renderPrereview } from "./prereview.js";
import { idleText } from "./rows.js";
import type { BranchState } from "./state.js";

const METHOD = "prreview.run";
const SYNC = "Sync Branch Now";
const RETRY = "Retry";
const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const CHANGED = "Nimbus: the branch changed while reading — try again.";
const MAX_TICKS = 3;

export interface PreReviewDeps {
  client(): { prreviewRun(p: PrreviewRunParams): Promise<PrreviewRunResult> } | undefined;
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
    const choice = await deps.info(
      oneLine(
        `No pull request is indexed for \`${state.branch}\` yet. Pre-review needs the pull request to be open and synced.`,
      ),
      SYNC,
    );
    if (choice === SYNC) await deps.syncNow();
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
    await reportFailure(e, deps);
  }
}

async function reportFailure(e: unknown, deps: PreReviewDeps): Promise<void> {
  const code = jsonRpcErrorCode(e);
  const message = oneLine(errMsg(e));
  if (code === -32602) {
    const choice = await deps.error(
      `The Gateway couldn't find this pull request in its index: ${message}`,
      SYNC,
    );
    if (choice === SYNC) await deps.syncNow();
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
  if (choice === RETRY) await runPreReview(deps);
}
