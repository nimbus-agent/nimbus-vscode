import type { TourPlanResult } from "@nimbus-dev/client";
import { jsonRpcErrorCode } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { errMsg } from "../logging.js";
import { oneLine, plainLine } from "../markdown-text.js";
import { isMethodNotFound, type UnsupportedLatch } from "../rpc-errors.js";
import { TOUR_METHOD, TOUR_NO_INDEX, TOUR_UNSUPPORTED, type TourClientLike } from "./client.js";
import { renderTour, TOUR_TITLE } from "./render.js";

// Show a Tour…, over injected deps. It reads the local index and reaches no
// model, so it is not gated. Only the read sits in a try; render and open run
// after it, so a render failure never offers Retry. No `vscode`.

export const TOUR_PROGRESS = "Planning a tour of your index…";

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const CONNECTION_CHANGED = "The Gateway connection changed; run the command again.";
const BAD_SHAPE = "The Gateway sent a tour this editor cannot read.";
const RETRY = "Retry";
const NOTIFY_MAX = 80;

export interface TourCommandDeps extends CommandUi {
  client(): TourClientLike | undefined;
  latch: UnsupportedLatch;
}

export function createTourCommands(deps: TourCommandDeps): { show(): Promise<void> } {
  async function show(): Promise<void> {
    let plan: TourPlanResult;
    for (;;) {
      const latched = deps.latch.get(TOUR_METHOD);
      if (latched !== undefined) {
        void deps.warn(latched);
        return;
      }
      const c = deps.client();
      if (c === undefined) {
        void deps.info(NOT_CONNECTED);
        return;
      }
      try {
        plan = await deps.withProgress(TOUR_PROGRESS, () => c.tourPlan({}));
        break;
      } catch (e) {
        // An answer from a connection since replaced says nothing about this one.
        const current = deps.client();
        if (current !== c) {
          if (current === undefined) void deps.info(NOT_CONNECTED);
          else void deps.warn(CONNECTION_CHANGED);
          return;
        }
        const code = jsonRpcErrorCode(e);
        deps.log.info(`${TOUR_METHOD} failed (code ${code === undefined ? "none" : code})`);
        if (isMethodNotFound(e)) {
          deps.latch.set(TOUR_METHOD, TOUR_UNSUPPORTED);
          deps.log.info("tour: the Gateway has no such method");
          void deps.warn(TOUR_UNSUPPORTED);
          return;
        }
        if (code === -32603) {
          deps.log.info(`tour: ${oneLine(errMsg(e))}`);
          void deps.warn(TOUR_NO_INDEX);
          return;
        }
        if (code === -32602) {
          deps.log.info(`tour: ${oneLine(errMsg(e))}`);
          void deps.error(plainLine(errMsg(e), NOTIFY_MAX));
          return;
        }
        const message = `Nimbus could not plan a tour: ${plainLine(errMsg(e), NOTIFY_MAX)}`;
        const choice = await deps.error(message, RETRY);
        if (choice !== RETRY) return;
      }
    }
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
