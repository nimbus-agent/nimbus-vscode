// What the secret scan is given.

import type {
  ConnectorSyncStatus,
  SecurityScanHandle,
  SecurityScanOptions,
  SecurityScanParams,
} from "@nimbus-dev/client";
import type { VersionReader } from "../../gateway-version.js";
import type { UnsupportedLatch } from "../../rpc-errors.js";
import type { CancellationTokenLike, QuickPickItemLike } from "../../vscode-shim.js";
import type { LocateClientLike } from "../locate.js";

export type PickItem<T> = QuickPickItemLike & { value?: T };

export interface SecretScanClientLike extends LocateClientLike, VersionReader {
  securityScan(params: SecurityScanParams, opts: SecurityScanOptions): Promise<SecurityScanHandle>;
  connectorListStatus(): Promise<ConnectorSyncStatus[]>;
}

export interface SecretScanDeps {
  client(): SecretScanClientLike | undefined;
  latch: UnsupportedLatch;
  /**
   * Whether this Gateway scans in the background, can be stopped and takes a
   * folder (12.14.0 or later). False when its version cannot be read.
   */
  scansInBackground(client: SecretScanClientLike): Promise<boolean>;
  /** A modal warning: the message is its title, `detail` its body. */
  modal(message: string, detail: string, ...items: string[]): Thenable<string | undefined>;
  pick<T>(
    items: readonly PickItem<T>[],
    opts: { placeHolder: string },
  ): Thenable<PickItem<T> | undefined>;
  /** A non-cancellable notification; `report` sets its message. */
  withProgress<R>(title: string, body: (report: (msg: string) => void) => Promise<R>): Promise<R>;
  withCancellableProgress<R>(
    title: string,
    body: (token: CancellationTokenLike, report: (msg: string) => void) => Promise<R>,
  ): Promise<R>;
  open(title: string, content: string): Promise<void>;
  info(msg: string, ...items: string[]): Thenable<string | undefined>;
  error(msg: string, ...items: string[]): Thenable<string | undefined>;
  /** Opens a file at a zero-based line. */
  openFileAt(path: string, line: number): Promise<void>;
  openExternal(url: string): Promise<void>;
  folders(): readonly string[];
  /** Must map any failure to `undefined`. */
  realpath(p: string): Promise<string | undefined>;
  safeUrl(u: string): string | undefined;
  now(): number;
  /** Counts only. */
  log(msg: string): void;
  /** One macrotask: lets the client replay its buffered events before `done` is checked. */
  macrotask(): Promise<void>;
  /** A one-shot timer: `elapsed` resolves after `ms`; `dispose` stops it. */
  timer(ms: number): { elapsed: Promise<void>; dispose(): void };
}
