import type { TourPlanParams, TourPlanResult } from "@nimbus-dev/client";
import { jsonRpcErrorCode, TOUR_ROOT_NOT_CONFIGURED } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { errMsg } from "../logging.js";
import { plainLine } from "../markdown-text.js";
import { rpcDataToken, type UnsupportedLatch } from "../rpc-errors.js";
import { classifyTourError, TOUR_METHOD, type TourClientLike } from "./client.js";
import { renderTour, TOUR_TITLE } from "./render.js";

// Show a Tour…, over injected deps. It reads the local index and reaches no
// model, so it is not gated. Only the read sits in a try; render and open run
// after it, so a render failure never offers Retry. No `vscode`.

export const TOUR_PROGRESS = "Planning a tour of your index…";

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const CONNECTION_CHANGED = "The Gateway connection changed; run the command again.";
const BAD_SHAPE = "The Gateway sent a tour this editor cannot read.";
const COULD_NOT_PLAN = "Nimbus could not plan a tour.";
const RETRY = "Retry";

export const ROOT_NOT_CONFIGURED =
  "The folder open here is not under any of the Gateway's configured roots, so the tour cannot be aimed at it.";
export const WHOLE_INDEX = "Show the Whole-Index Tour";
const NOTIFY_MAX = 80;

export interface TourCommandDeps extends CommandUi {
  client(): TourClientLike | undefined;
  latch: UnsupportedLatch;
  /** Folder 0's path when it is on disk, sent as the tour's `root`; undefined plans the whole-index tour. */
  folder(): string | undefined;
}

export function createTourCommands(deps: TourCommandDeps): { show(): Promise<void> } {
  /** The client to plan through, or undefined once the reason there is none has been said. */
  function ready(): TourClientLike | undefined {
    const latched = deps.latch.get(TOUR_METHOD);
    if (latched !== undefined) {
      void deps.warn(latched);
      return undefined;
    }
    const c = deps.client();
    if (c === undefined) void deps.info(NOT_CONNECTED);
    return c;
  }

  /** Whether `c` is still the live client; when it is not, say why. */
  function stillLive(c: TourClientLike): boolean {
    const current = deps.client();
    if (current === c) return true;
    if (current === undefined) void deps.info(NOT_CONNECTED);
    else void deps.warn(CONNECTION_CHANGED);
    return false;
  }

  type Next = "stop" | "retry" | "wholeIndex";

  /** A failed read through `c`: say so, and decide whether, and how, to read again. */
  async function onFailure(c: TourClientLike, e: unknown, scoped: boolean): Promise<Next> {
    // An answer from a connection since replaced says nothing about this one.
    if (!stillLive(c)) return "stop";
    const code = jsonRpcErrorCode(e);
    deps.log.info(`${TOUR_METHOD} failed (code ${code === undefined ? "none" : code})`);
    if (scoped && rpcDataToken(e) === TOUR_ROOT_NOT_CONFIGURED) {
      const choice = await deps.info(ROOT_NOT_CONFIGURED, WHOLE_INDEX);
      return choice === WHOLE_INDEX ? "wholeIndex" : "stop";
    }
    return (await describeFailure(e)) ? "retry" : "stop";
  }

  /** Any other failure, said; true when the user asked to read again. */
  async function describeFailure(e: unknown): Promise<boolean> {
    const f = classifyTourError(e, deps.latch, deps.log);
    switch (f.kind) {
      case "unsupported":
      case "noIndex":
        void deps.warn(f.message);
        return false;
      case "invalid": {
        const shown = plainLine(f.message, NOTIFY_MAX);
        void deps.error(shown.trim() === "" ? COULD_NOT_PLAN : shown);
        return false;
      }
      case "failed": {
        const message = `Nimbus could not plan a tour: ${plainLine(f.message, NOTIFY_MAX)}`;
        const choice = await deps.error(message, RETRY);
        return choice === RETRY;
      }
    }
  }

  /** The plan, with the latch, the connection check and Retry; undefined once said why not. */
  async function readPlan(): Promise<{ plan: TourPlanResult } | undefined> {
    const folder = deps.folder();
    let params: TourPlanParams = folder === undefined ? {} : { root: folder };
    for (;;) {
      const c = ready();
      if (c === undefined) return undefined;
      let plan: TourPlanResult;
      const sent = params;
      try {
        plan = await deps.withProgress(TOUR_PROGRESS, () => c.tourPlan(sent));
      } catch (e) {
        const next = await onFailure(c, e, sent.root !== undefined);
        if (next === "stop") return undefined;
        if (next === "wholeIndex") params = {};
        continue;
      }
      // A plan from a connection replaced during the read is that Gateway's
      // index, not this one's: not rendered.
      return stillLive(c) ? { plan } : undefined;
    }
  }

  async function show(): Promise<void> {
    const got = await readPlan();
    if (got === undefined) return;
    const { plan } = got;
    if (typeof plan !== "object" || plan === null) {
      void deps.error(BAD_SHAPE);
      return;
    }
    try {
      await deps.open(TOUR_TITLE, renderTour(plan, deps.now()));
    } catch (e) {
      deps.log.error("tour arrived but the tab could not be shown");
      void deps.error(
        `The tour arrived but could not be shown: ${plainLine(errMsg(e), NOTIFY_MAX)}`,
      );
    }
  }

  return { show };
}
