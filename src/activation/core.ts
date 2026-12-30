/**
 * The objects nearly every feature needs, built first: log, settings, the session
 * store, the pre-flight gate, the progress runners and the Gateway connection.
 */
import { homedir, tmpdir } from "node:os";

import { discoverSocketPath, type NimbusClient } from "@nimbus-dev/client";
import { createSessionStore } from "../chat/session-store.js";
import type { ConnectionManager } from "../connection/connection-manager.js";
import { createConnectionManager } from "../connection/connection-manager.js";
import { openEditorClient } from "../connection/open-client.js";
import { createEgressGate } from "../egress/gate.js";
import type { ProgressRunner } from "../egress/gated-client.js";
import { droppedRoots } from "../egress/leak-check.js";
import { createPreflightSkipStore } from "../egress/skip-store.js";
import { createLogger, errMsg, type Logger } from "../logging.js";
import type { Settings } from "../settings.js";
import { createSettings } from "../settings.js";
import type {
  CancellationTokenLike,
  CommandsApi,
  ExtensionContextLike,
  WindowApi,
  WorkspaceApi,
} from "../vscode-shim.js";
import { PROGRESS_LOCATION_NOTIFICATION } from "../vscode-shim.js";
import type { ActivateDeps } from "./deps.js";
import type { EditorHost } from "./editor-host.js";
import { createStartFailure, type StartFailure } from "./start-failure.js";

export interface Core {
  readonly ctx: ExtensionContextLike;
  readonly window: WindowApi;
  readonly workspace: WorkspaceApi;
  readonly commands: CommandsApi;
  readonly settings: Settings;
  readonly log: Logger;
  readonly connection: ConnectionManager;
  /** Why the last automatic start of the Gateway failed, until a connection succeeds. */
  readonly startFailure: StartFailure;
  /** The connection's client, whatever the connection's state. */
  readonly nimbus: () => NimbusClient | undefined;
  /** The live client, or undefined unless connected; read per call, never captured. */
  readonly connectedClient: () => NimbusClient | undefined;
  readonly register: (id: string, handler: (...args: unknown[]) => unknown) => void;
  readonly openExternalUrl: (url: string) => Promise<void>;
}

export function createCore(ctx: ExtensionContextLike, deps: ActivateDeps, editor: EditorHost) {
  const out = deps.window.createOutputChannel("Nimbus");
  ctx.subscriptions.push(out);

  const settings = createSettings(deps.workspace);
  const log = createLogger(out, () => settings.logLevel());
  log.info("Nimbus VS Code extension activating");

  const sessionStore = createSessionStore(ctx.workspaceState);

  // Leak-check needles, resolved fresh each time so a folder opened mid-session
  // is picked up. They are held locally and never sent.
  //
  // tmpdir() earns its place on macOS, where it is /var/folders/<hash>/T —
  // long, specific, and NOT under homedir, so nothing else would catch it. On
  // Windows it lives under homedir (redundant but harmless) and on Linux it is
  // usually "/tmp", which leak-check drops for being too short to search for
  // safely. Passing it unconditionally is therefore safe: the threshold, not
  // this call site, decides whether it is specific enough to use.
  const egressRoots = (): readonly string[] => {
    const folders = deps.workspace.workspaceFolders ?? [];
    return [...folders.map((f) => f.uri.fsPath), homedir(), tmpdir()];
  };
  // Narrowing coverage silently reads as "we checked everything". Say what was
  // dropped, once, at activation.
  const droppedNeedles = droppedRoots(egressRoots());
  if (droppedNeedles.length > 0) {
    log.debug(
      `egress: leak check skipping ${droppedNeedles.length} short root(s): ${droppedNeedles.join(", ")}`,
    );
  }
  const preflightSkips = createPreflightSkipStore(ctx.workspaceState);
  const egressGate = createEgressGate({
    window: deps.window,
    // A small retention bound: a full outbound prompt is among the largest
    // strings this extension builds, and the shared opener keeps 50.
    openReadonly: deps.openReadonlyJson ?? editor.readonlyJsonOpener(ctx, 5, log),
    skips: preflightSkips,
    isTrusted: () => deps.workspace.isTrusted,
    roots: egressRoots,
    log,
  });

  // Handed to every gated invoke so the "sending…" notification is raised by the
  // seam, after the gate clears, rather than by the call site around it — which
  // would put it on screen while the preview is still asking whether to send.
  // A ProgressRunner body takes no arguments; the wrapper drops withProgress's
  // (progress, token) explicitly rather than leaning on JS arity, so the two
  // signatures are visibly reconciled at the seam.
  const runWithProgress: ProgressRunner = (title, body) =>
    Promise.resolve(
      deps.window.withProgress({ location: PROGRESS_LOCATION_NOTIFICATION, title }, () => body()),
    );

  // A workflow run is the one send long enough to be worth interrupting, so it
  // gets the cancellable variant and hands the token down to the run surface.
  // withProgress calls its task as (progress, token): the SECOND argument is the
  // one the run surface subscribes to. Passing `body` straight through handed it
  // the Progress object and every run died on the first
  // token.onCancellationRequested.
  const runWithCancellableProgress = <R>(
    title: string,
    body: (token: CancellationTokenLike) => Promise<R>,
  ): Promise<R> =>
    Promise.resolve(
      deps.window.withProgress(
        { location: PROGRESS_LOCATION_NOTIFICATION, title, cancellable: true },
        (_progress, token) => body(token),
      ),
    );

  const openClient = deps.openClient ?? openEditorClient;
  const discoverSocket = deps.discoverSocket ?? discoverSocketPath;

  const connection = createConnectionManager({
    open: openClient,
    discoverSocket: async () => {
      const override = settings.socketPath();
      if (override.length > 0) return { socketPath: override, source: "settings" };
      return await discoverSocket();
    },
    log,
  });
  ctx.subscriptions.push({ dispose: () => void connection.dispose() });

  // The connection manager is typed to the minimal NimbusClientLike; every real
  // call site needs the full NimbusClient. Narrow it in one place.
  const nimbus = (): NimbusClient | undefined => connection.client() as NimbusClient | undefined;

  // The live client, or undefined unless connected; read per call, never captured.
  const connectedClient = (): NimbusClient | undefined =>
    connection.current().kind === "connected" ? nimbus() : undefined;

  const register = (id: string, handler: (...args: unknown[]) => unknown): void => {
    ctx.subscriptions.push(deps.commands.registerCommand(id, handler));
  };

  const openExternalUrl = async (url: string): Promise<void> => {
    try {
      await editor.openExternal(url);
    } catch (e) {
      log.warn(`openExternal failed: ${errMsg(e)}`);
    }
  };

  const core: Core = {
    ctx,
    window: deps.window,
    workspace: deps.workspace,
    commands: deps.commands,
    settings,
    log,
    connection,
    startFailure: createStartFailure(),
    nimbus,
    connectedClient,
    register,
    openExternalUrl,
  };
  return {
    core,
    out,
    sessionStore,
    egressRoots,
    preflightSkips,
    egressGate,
    runWithProgress,
    runWithCancellableProgress,
  };
}
