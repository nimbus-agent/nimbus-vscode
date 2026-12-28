// Waiting for the owner to answer a gated connector call, with a way out.

import { errMsg } from "../../logging.js";
import type { DisposableLike } from "../../vscode-shim.js";
import { PROGRESS_LOCATION_NOTIFICATION } from "../../vscode-shim.js";
import type { ConnectorCommandDeps } from "../commands.js";
import type { ConnectorOutcome } from "../outcome.js";

/**
 * The HITL-gated calls block until the owner answers. We add no timer of our
 * own: the Gateway refuses an unanswered prompt after 2 minutes, and the
 * transport's request timeout is a little longer. The notification IS
 * cancellable, so the user is never stuck behind it.
 *
 * Cancelling abandons the WAIT, not the request. The RPC has no cancel (none
 * of the connector methods takes one), so the approval prompt in this window
 * stays open and an approved change still applies. The Gateway takes the answer
 * from this connection only. The `abandoned` wording says the request is not
 * cancelled rather than implying the action was called off.
 */
export async function awaitingConsent(
  deps: ConnectorCommandDeps,
  title: string,
  task: () => Promise<ConnectorOutcome>,
): Promise<ConnectorOutcome> {
  return await deps.window.withProgress(
    { location: PROGRESS_LOCATION_NOTIFICATION, title, cancellable: true },
    // Reporter FIRST — the argument order that broke every workflow run once.
    async (_progress, token) =>
      await new Promise<ConnectorOutcome>((resolve) => {
        let settled = false;
        // Held in a mutable binding, not a `const` closed over below: an
        // already-cancelled token can invoke the callback SYNCHRONOUSLY from
        // inside onCancellationRequested, before the registration returns —
        // reading a `const sub` there is a temporal-dead-zone throw, which
        // would surface as "Removing … failed: Cannot access 'sub'".
        let sub: DisposableLike | undefined;
        const finish = (o: ConnectorOutcome): void => {
          if (settled) return;
          settled = true;
          sub?.dispose();
          resolve(o);
        };
        // Registered before the task is started so a cancellation that lands
        // in the same tick cannot be missed.
        sub = token.onCancellationRequested(() => finish({ kind: "abandoned" }));
        // The synchronous case above leaves the listener undisposed, because
        // `finish` ran while `sub` was still undefined. Settle that here.
        if (settled) sub.dispose();
        void task().then(
          (o) => finish(o),
          // ConnectorOps normalises its own failures, so a rejection here is
          // the unreachable belt-and-braces path `run()` also guards.
          (e: unknown) => finish({ kind: "failed", message: errMsg(e) }),
        );
      }),
  );
}
