/**
 * The views a Gateway push keeps current: Connectors and the egress ledger, each
 * behind a debounce.
 */

import { createDebouncer } from "../context/debounce.js";
import { createEgressView } from "../sidebar/egress-view.js";

import type { Core } from "./core.js";
import type { StatusPolling } from "./status-polling.js";

export function createLiveFeeds(core: Core, status: StatusPolling) {
  const { ctx, log, connection, nimbus } = core;
  const { connectorsView, pollEgressBadge } = status;

  // Debouncer is { trigger(): void; dispose(): void }, so it already satisfies
  // DisposableLike ({ dispose(): void }) structurally — push it directly, no
  // wrapper object needed, and its pending timer is cleared on deactivate.
  const connectorRefresh = createDebouncer(250, () => connectorsView.refresh());
  ctx.subscriptions.push(connectorRefresh);

  // Created here, ahead of `resubscribe` and the state listener, because both
  // reach it — the same ordering `connectorsView` follows.
  const egressView = createEgressView({
    connection,
    getClient: () => nimbus(),
    log,
    noteTransportFailure: (e) => connection.noteTransportFailure(e),
  });
  // egress.appended events land in bursts (the Gateway coalesces into 250 ms
  // windows); this bounds the extension's own reads to two a second. The event
  // carries a row id, not the head hash the badge shows, so the badge still
  // reads egressHead. Cancelled on every transition away from `connected`.
  let latestHeadId = 0;
  const egressFeed = createDebouncer(500, () => {
    void pollEgressBadge();
    void egressView.appendLatest(latestHeadId);
  });
  ctx.subscriptions.push(egressFeed);

  return {
    connectorRefresh,
    egressView,
    egressFeed,
    /** An `egress.appended` event: remember the newest row and read it soon. */
    egressAppended: (headId: number): void => {
      latestHeadId = headId;
      egressFeed.trigger();
    },
  };
}

export type LiveFeeds = ReturnType<typeof createLiveFeeds>;
