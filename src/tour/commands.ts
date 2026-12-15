import type { TourPlanResult } from "@nimbus-dev/client";
import { jsonRpcErrorCode } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { errMsg } from "../logging.js";
import { plainLine } from "../markdown-text.js";
import type { UnsupportedLatch } from "../rpc-errors.js";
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
const NOTIFY_MAX = 80;

export interface TourCommandDeps extends CommandUi {
  client(): TourClientLike | undefined;
  latch: UnsupportedLatch;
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

  /** A failed read through `c`: say so, and decide whether to read again. */
  async function onFailure(c: TourClientLike, e: unknown): Promise<boolean> {
    // An answer from a connection since replaced says nothing about this one.
    if (!stillLive(c)) return false;
    const code = jsonRpcErrorCode(e);
    deps.log.info(`${TOUR_METHOD} failed (code ${code === undefined ? "none" : code})`);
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
    for (;;) {
      const c = ready();
      if (c === undefined) return undefined;
      let plan: TourPlanResult;
      try {
        plan = await deps.withProgress(TOUR_PROGRESS, () => c.tourPlan({}));
      } catch (e) {
        if (!(await onFailure(c, e))) return undefined;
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
