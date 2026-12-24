/**
 * What happens as the connection comes and goes: push subscriptions re-attached,
 * caches dropped, pollers told, the Gateway auto-started; and the settings that
 * take effect without a reload.
 */
import { spawn as nodeSpawn } from "node:child_process";

import type { createAgentKit } from "../agent-kit-commands.js";
import { type AutoStarter, createAutoStarter } from "../connection/auto-start.js";
import { pingSocket } from "../connection/ping-socket.js";
import type { createHitlRouter } from "../hitl/hitl-router.js";
import type { Logger } from "../logging.js";
import type { createOncallChipController } from "../oncall/chip.js";
import type { DisposableLike } from "../vscode-shim.js";
import type { Approvals } from "./approvals.js";
import type { Core } from "./core.js";
import type { ActivateDeps } from "./deps.js";
import type { LiveFeeds } from "./live-feeds.js";
import type { ServiceCaches } from "./service-caches.js";
import type { StatusPolling } from "./status-polling.js";

// Drop a subscription that belongs to a connection we have already lost. The
// client it came from may be gone, so `dispose()` throwing is expected rather
// than exceptional — and must not stop the caller from installing the
// replacement, which is the whole point of disposing the old one.
function disposeQuietly(d: DisposableLike | undefined): void {
  if (d === undefined) return;
  try {
    d.dispose();
  } catch {
    /* ignore */
  }
}

export function createGatewayStarter(
  log: Logger,
  overrides: Pick<ActivateDeps, "autoStarter" | "spawnProcess">,
): AutoStarter {
  const spawnProcess = overrides.spawnProcess ?? nodeSpawn;
  return (
    overrides.autoStarter ??
    createAutoStarter({
      // `windowsHide`: the started `nimbus` shows no window of its own on Windows. A window
      // the gateway opens later is the gateway's to prevent, not something this flag reaches.
      spawn: (cmd, args) =>
        spawnProcess(cmd, args, { detached: true, stdio: "ignore", windowsHide: true }),
      pingSocket,
      log,
    })
  );
}

export function watchConnection(deps: {
  core: Core;
  autoStart: AutoStarter;
  status: StatusPolling;
  feeds: LiveFeeds;
  caches: ServiceCaches;
  approvals: Approvals;
  oncallChip: ReturnType<typeof createOncallChipController>;
  hitlRouter: ReturnType<typeof createHitlRouter>;
  agentKit: ReturnType<typeof createAgentKit>;
  refreshAgentsView: () => void;
  incidentsChanged: () => void;
  briefingReady: () => void;
}): void {
  const { core, autoStart, status, feeds, caches, oncallChip, hitlRouter, agentKit } = deps;
  const { ctx, workspace, commands, settings, log, connection, nimbus } = core;
  const { connectorRefresh, egressFeed } = feeds;
  const approvals = deps.approvals.controller;

  let autoStartInFlight = false;

  let hitlSubscription: DisposableLike | undefined;
  let connectorConfigSubscription: DisposableLike | undefined;
  let egressSubscription: DisposableLike | undefined;
  let approvalsSubscription: DisposableLike | undefined;
  let incidentsSubscription: DisposableLike | undefined;
  let briefingSubscription: DisposableLike | undefined;
  // Re-point the push subscriptions at the client this connection produced.
  // Each is torn down first: the old ones belong to a client that is gone, and
  // leaving them attached would double-deliver every request after a reconnect.
  const resubscribe = (): void => {
    const c = nimbus();
    if (c === undefined) return;
    disposeQuietly(hitlSubscription);
    hitlSubscription = c.subscribeHitl((req) => {
      void hitlRouter.handle(req);
    });
    disposeQuietly(connectorConfigSubscription);
    connectorConfigSubscription = c.subscribeConnectorConfigChanged(() => {
      connectorRefresh.trigger();
      oncallChip.connectorConfigChanged();
    });
    disposeQuietly(egressSubscription);
    egressSubscription = c.subscribeEgressAppended((ev) => {
      feeds.egressAppended(ev.headId);
    });
    disposeQuietly(approvalsSubscription);
    approvalsSubscription = c.subscribeApprovalsChanged((ev) => approvals.changed(ev));
    disposeQuietly(incidentsSubscription);
    incidentsSubscription = c.subscribeIncidentAssembled(() => deps.incidentsChanged());
    disposeQuietly(briefingSubscription);
    briefingSubscription = c.subscribeBriefingReady(() => deps.briefingReady());
  };

  // Fire-and-forget: the caller is a state listener and must not be held open
  // by a spawn. `autoStartInFlight` is cleared in the `finally` so a failed
  // spawn does not wedge every later disconnect out of ever retrying.
  const beginAutoStart = (socketPath: string): void => {
    autoStartInFlight = true;
    void (async (): Promise<void> => {
      try {
        const r = await autoStart.spawn(socketPath);
        if (r.kind === "ok") {
          await connection.reconnectNow();
        } else if (r.kind === "spawn-error") {
          log.error(`Auto-start failed: ${r.message}`);
        } else {
          log.warn(`Auto-start timeout waiting for ${r.socketPath}`);
        }
      } finally {
        autoStartInFlight = false;
      }
    })();
  };

  const stateSub = connection.onState((s) => {
    status.render(s);
    if (s.kind !== "connected") egressFeed.dispose();
    void commands.executeCommand("setContext", "nimbus.connected", s.kind === "connected");
    if (s.kind === "connected") {
      resubscribe();
      // The catalog and deploy checks belong to the Gateway that produced them.
      caches.drop();
      // After the caches are dropped, so the chip's first read is not fenced.
      oncallChip.connected();
      approvals.connected();
      void agentKit.maybeHint();
      log.info(`Nimbus connected to Gateway at ${s.socketPath}`);
      return;
    }
    oncallChip.disconnected();
    // The chip's disconnect cleared its cache and so the shared latch.
    caches.oncallService.clear();
    caches.cost.clear();
    approvals.disconnected();
    if (s.kind === "disconnected" && settings.autoStartGateway() && !autoStartInFlight) {
      beginAutoStart(s.socketPath);
    }
  });
  ctx.subscriptions.push(
    { dispose: () => stateSub.dispose() },
    {
      dispose: () => {
        if (hitlSubscription !== undefined) hitlSubscription.dispose();
      },
    },
    {
      dispose: () => {
        if (connectorConfigSubscription !== undefined) connectorConfigSubscription.dispose();
      },
    },
    { dispose: () => disposeQuietly(egressSubscription) },
    { dispose: () => disposeQuietly(approvalsSubscription) },
    { dispose: () => disposeQuietly(incidentsSubscription) },
    { dispose: () => disposeQuietly(briefingSubscription) },
  );

  const cfgSub = workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration("nimbus")) {
      status.render(connection.current());
    }
    if (e.affectsConfiguration("nimbus.agents")) deps.refreshAgentsView();
    if (e.affectsConfiguration("nimbus.oncall")) oncallChip.settingChanged();
    if (e.affectsConfiguration("nimbus.approvals")) approvals.settingChanged();
    if (e.affectsConfiguration("nimbus.statusBarPollMs")) {
      status.restartPollTimer();
    }
  });
  ctx.subscriptions.push(cfgSub);
}
