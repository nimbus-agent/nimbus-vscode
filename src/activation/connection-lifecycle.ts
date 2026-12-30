/**
 * What happens as the connection comes and goes: push subscriptions re-attached,
 * caches dropped, pollers told, the Gateway auto-started; and the settings that
 * take effect without a reload.
 */
import { spawn as nodeSpawn } from "node:child_process";

import type { NimbusClient } from "@nimbus-dev/client";

import type { createAgentKit } from "../agent-kit-commands.js";
import { type AutoStarter, createAutoStarter } from "../connection/auto-start.js";
import { pingSocket } from "../connection/ping-socket.js";
import type { createHitlRouter } from "../hitl/hitl-router.js";
import { errMsg, type Logger } from "../logging.js";
import type { createOncallChipController } from "../oncall/chip.js";
import type { DisposableLike } from "../vscode-shim.js";
import type { Approvals } from "./approvals.js";
import type { Core } from "./core.js";
import type { ActivateDeps } from "./deps.js";
import type { LiveFeeds } from "./live-feeds.js";
import type { ServiceCaches } from "./service-caches.js";
import { showStartFailure } from "./start-failure.js";
import type { StatusPolling } from "./status-polling.js";

/** After a failed start, how long until the next automatic one. Connecting is still tried meanwhile. */
const START_RETRY_MS = 30_000;

// Drop a subscription that belongs to a connection we have already lost. The
// client it came from may be gone, so `dispose()` throwing is expected rather
// than exceptional — and must not stop the caller from installing the
// replacement, which is the whole point of disposing the old one.
function disposeQuietly(d: DisposableLike): void {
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
  const { ctx, window, workspace, commands, settings, log, connection, startFailure, nimbus } =
    core;
  const { connectorRefresh, egressFeed } = feeds;
  const approvals = deps.approvals.controller;

  let autoStartInFlight = false;
  let nextAutoStartAt = 0;

  /** The Gateway's push notifications the extension follows, on the client of the current connection. */
  const pushes: ReadonlyArray<(client: NimbusClient) => DisposableLike> = [
    (client) => client.subscribeHitl((req) => void hitlRouter.handle(req)),
    (client) =>
      client.subscribeConnectorConfigChanged(() => {
        connectorRefresh.trigger();
        oncallChip.connectorConfigChanged();
      }),
    (client) => client.subscribeEgressAppended((ev) => feeds.egressAppended(ev.headId)),
    (client) => client.subscribeApprovalsChanged((ev) => approvals.changed(ev)),
    (client) => client.subscribeIncidentAssembled(() => deps.incidentsChanged()),
    (client) => client.subscribeBriefingReady(() => deps.briefingReady()),
  ];
  const subscriptions: DisposableLike[] = [];
  const unsubscribe = (): void => {
    for (const old of subscriptions.splice(0)) disposeQuietly(old);
  };
  // Re-point the push subscriptions at the client this connection produced.
  // The old ones are torn down first: they belong to a client that is gone, and
  // leaving them attached would double-deliver every request after a reconnect.
  const resubscribe = (): void => {
    const client = nimbus();
    if (client === undefined) return;
    unsubscribe();
    for (const subscribe of pushes) subscriptions.push(subscribe(client));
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
          return;
        }
        if (r.kind === "spawn-error") log.error(`Auto-start failed: ${r.message}`);
        else log.warn(`Auto-start timeout waiting for ${r.socketPath}`);
        // A Gateway that came up on its own while this start was waiting is no failure.
        if (connection.current().kind === "connected") return;
        nextAutoStartAt = Date.now() + START_RETRY_MS;
        // Not awaited: the notification may stay open for as long as the user likes.
        if (startFailure.record(r)) void showStartFailure(window, core.openExternalUrl, r);
        status.render(connection.current());
      } finally {
        autoStartInFlight = false;
      }
    })();
  };

  const stateSub = connection.onState((s) => {
    if (s.kind === "connected") {
      startFailure.clear();
      nextAutoStartAt = 0;
    }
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
    const mayStart = !autoStartInFlight && Date.now() >= nextAutoStartAt;
    if (s.kind === "disconnected" && settings.autoStartGateway() && mayStart) {
      beginAutoStart(s.socketPath);
    }
  });
  ctx.subscriptions.push({ dispose: () => stateSub.dispose() }, { dispose: unsubscribe });

  const cfgSub = workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration("nimbus")) {
      status.render(connection.current());
    }
    // The path is read when a connection is made, so a new one needs a new connection.
    if (e.affectsConfiguration("nimbus.socketPath")) {
      nextAutoStartAt = 0;
      connection.reconnectNow().catch((err: unknown) => {
        log.warn(`Reconnect after a socketPath change failed: ${errMsg(err)}`);
      });
    }
    if (e.affectsConfiguration("nimbus.agents")) deps.refreshAgentsView();
    if (e.affectsConfiguration("nimbus.connectors")) status.connectorsView.refresh();
    if (e.affectsConfiguration("nimbus.oncall")) oncallChip.settingChanged();
    if (e.affectsConfiguration("nimbus.approvals")) approvals.settingChanged();
    if (e.affectsConfiguration("nimbus.statusBarPollMs")) {
      status.restartPollTimer();
    }
  });
  ctx.subscriptions.push(cfgSub);
}
