import type { StandingFire, StandingRuleView } from "@nimbus-dev/client";
import { RETRY, readWithRetry, readyClient } from "../command-read.js";
import type { CommandUi } from "../command-ui.js";
import { errMsg } from "../logging.js";
import { noCodicons, oneLine, plainLine } from "../markdown-text.js";
import { isMethodNotFound, type UnsupportedLatch } from "../rpc-errors.js";
import {
  STANDING_CONNECTION_CHANGED,
  STANDING_GONE,
  STANDING_GONE_TOKENS,
  STANDING_METHOD,
  STANDING_UNSUPPORTED,
  type StandingClientLike,
  standingErrorToken,
} from "./client.js";
import { renderStandingRule, standingTitle } from "./render.js";
import { orderRules, ruleDescription, ruleLabel } from "./rows.js";

// The two standing-approval commands, over injected deps: the palette's pick
// and a Workflows-view row's key. Both read only; neither reaches a model.
// Every read after the first goes through the client that made it, so a rule
// picked on one Gateway is never asked about on another. No `vscode`.

export const NO_STANDING = "There are no standing approvals on this Gateway.";
const PICK_PLACEHOLDER = "Which standing approval?";
const LIST_PROGRESS = "Reading the standing approvals…";
const SHOW_PROGRESS = "Reading the standing approval…";
const MESSAGE_MAX = 80;

export interface StandingCommandDeps extends CommandUi {
  client(): StandingClientLike | undefined;
  latch: UnsupportedLatch;
  /** A Workflows-view row's key → the rule from that view's last load. */
  resolve(key: string): StandingRuleView | undefined;
  refreshView(): void;
}

type Pick = { label: string; description: string; rule: StandingRuleView };

/** What a failed read means; the latch and the log are handled here. */
type Failure = "gone" | "unsupported" | "replaced" | "other";

function classify(deps: StandingCommandDeps, e: unknown, origin: StandingClientLike): Failure {
  if (deps.client() !== origin) return "replaced";
  if (isMethodNotFound(e)) {
    deps.latch.set(STANDING_METHOD, STANDING_UNSUPPORTED);
    return "unsupported";
  }
  const token = standingErrorToken(e);
  if (token !== undefined && STANDING_GONE_TOKENS.has(token)) return "gone";
  return "other";
}

/** Says what a non-retryable failure means; true when it was one. */
function settle(deps: StandingCommandDeps, f: Failure): boolean {
  switch (f) {
    case "replaced":
      void deps.warn(STANDING_CONNECTION_CHANGED);
      return true;
    case "unsupported":
      void deps.warn(STANDING_UNSUPPORTED);
      return true;
    case "gone":
      void deps.warn(STANDING_GONE);
      deps.refreshView();
      return true;
    case "other":
      return false;
  }
}

async function offerRetry(deps: StandingCommandDeps, what: string, e: unknown): Promise<boolean> {
  deps.log.warn(`standing: ${what} failed: ${oneLine(errMsg(e))}`);
  const answer = await deps.error(
    `Nimbus could not read ${what}: ${plainLine(errMsg(e), MESSAGE_MAX)}`,
    RETRY,
  );
  return answer === RETRY;
}

type Fires = PromiseSettledResult<{ fires: StandingFire[] }>;

/**
 * The fire history, or "stop" once the user has been told why nothing opens.
 * Only an ordinary failure of the history degrades to a rule without one.
 */
function historyOf(
  deps: StandingCommandDeps,
  origin: StandingClientLike,
  fires: Fires,
): { fires: StandingFire[] | undefined } | "stop" {
  if (fires.status === "fulfilled") return { fires: fires.value.fires };
  const f = classify(deps, fires.reason, origin);
  if (f !== "other") {
    settle(deps, f);
    return "stop";
  }
  deps.log.warn(`standing: the fire history failed: ${oneLine(errMsg(fires.reason))}`);
  return { fires: undefined };
}

/** Reads one rule and its fires through `origin`, then opens the tab. */
async function openRule(
  deps: StandingCommandDeps,
  origin: StandingClientLike,
  id: string,
): Promise<void> {
  for (;;) {
    if (deps.client() !== origin) {
      void deps.warn(STANDING_CONNECTION_CHANGED);
      return;
    }
    const [shown, fires] = await deps.withProgress(SHOW_PROGRESS, () =>
      Promise.allSettled([origin.standingShow(id), origin.standingFires({ id })]),
    );
    if (shown.status === "rejected") {
      if (settle(deps, classify(deps, shown.reason, origin))) return;
      if (await offerRetry(deps, "the standing approval", shown.reason)) continue;
      return;
    }
    const history = historyOf(deps, origin, fires);
    if (history === "stop") return;
    const rule = shown.value.rule;
    await deps.open(standingTitle(rule), renderStandingRule(rule, history.fires, deps.now()));
    return;
  }
}

async function pickAndOpen(deps: StandingCommandDeps): Promise<void> {
  const origin = readyClient(deps, STANDING_METHOD);
  if (origin === undefined) return;
  const rules: StandingRuleView[] | undefined = await readWithRetry(
    deps,
    LIST_PROGRESS,
    async () => (await origin.standingList()).rules,
    async (e) =>
      !settle(deps, classify(deps, e, origin)) &&
      (await offerRetry(deps, "the standing approvals", e)),
  );
  if (rules === undefined) return;
  if (rules.length === 0) {
    void deps.info(NO_STANDING);
    return;
  }
  const now = deps.now();
  const items: Pick[] = orderRules(rules).map((rule) => ({
    label: noCodicons(ruleLabel(rule)),
    description: noCodicons(ruleDescription(rule, now)),
    rule,
  }));
  const picked = await deps.pick(items, { placeHolder: PICK_PLACEHOLDER });
  if (picked === undefined) return;
  await openRule(deps, origin, picked.rule.id);
}

export function createStandingCommands(deps: StandingCommandDeps): {
  showAll(): Promise<void>;
  showOne(arg: unknown): Promise<void>;
} {
  async function showOne(arg: unknown): Promise<void> {
    const rule = typeof arg === "string" ? deps.resolve(arg) : undefined;
    if (rule === undefined) {
      deps.log.debug("standing: a row's key resolved to no rule; nothing read");
      return;
    }
    const origin = readyClient(deps, STANDING_METHOD);
    if (origin === undefined) return;
    await openRule(deps, origin, rule.id);
  }

  return { showAll: () => pickAndOpen(deps), showOne };
}
