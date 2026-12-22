// The security commands over a faked client and UI, and the findings they return.

import { resolve } from "node:path";
import type {
  ConnectorSyncStatus,
  SecurityFinding,
  SecurityScanHandle,
  SecurityScanOptions,
  SecurityScanOutcome,
  SecurityScanParams,
} from "@nimbus-dev/client";
import { vi } from "vitest";
import { createUnsupportedLatch } from "../../../src/rpc-errors.js";
import type {
  PickItem,
  SecretScanClientLike,
  SecretScanDeps,
} from "../../../src/security/commands.js";
import type { QueryItemsParams, QueryItemsResult } from "../../../src/security/locate.js";

export const ROOT = resolve("/w/repo");
export const SNIPPET = "SENTINEL-SNIPPET-7f3a";
export const MATCH = "SENTINEL-MATCH-91bc";

export function finding(over: Partial<SecurityFinding> = {}): SecurityFinding {
  return {
    item_id: "i1",
    service: "filesystem",
    type: "code_symbol",
    title: "config.ts",
    pattern_name: "aws-key",
    pattern_category: "api_key",
    match_redacted: MATCH,
    match_offset: 3,
    context_snippet: SNIPPET,
    modified_at_ms: 1_000_000,
    url: null,
    fingerprint: "fp1",
    external_id: "e1",
    blame: null,
    ...over,
  };
}

export function outcome(findings: SecurityFinding[], over: Partial<SecurityScanOutcome> = {}) {
  return {
    jobId: "j1",
    durationMs: 1200,
    scanned_at_ms: 1_000_000,
    items_scanned: 40,
    items_skipped_depth: 0,
    findings_count: findings.length,
    muted_count: 0,
    findings,
    skipped_connectors: [],
    ...over,
  } as SecurityScanOutcome;
}

function connector(serviceId: string, itemCount: number): ConnectorSyncStatus {
  return { serviceId, itemCount, lastSyncAt: 1 } as unknown as ConnectorSyncStatus;
}

type Progress = { title: string; cancellable: boolean; reports: string[]; cancel?: () => void };

export function make(over: Partial<SecretScanDeps> = {}) {
  let done: Promise<SecurityScanOutcome> = Promise.resolve(outcome([finding()]));
  const handle = (): SecurityScanHandle => ({ jobId: "j1", done, cancel: cancelFn });
  const cancelFn = vi.fn(async () => true);
  const securityScan = vi.fn(async (_p: SecurityScanParams, opts: SecurityScanOptions) => {
    opts.onProgress?.({ jobId: "j1", scanned: 40, total: 40 });
    return handle();
  });
  const connectorListStatus = vi.fn(async () => [connector("github", 12), connector("slack", 3)]);
  const queryItems = vi.fn(
    async (_p: QueryItemsParams): Promise<QueryItemsResult> => ({
      items: [
        {
          indexPrimaryKey: "filesystem:e1",
          rawMeta: { repoRoot: ROOT, file: "src/config.ts", excerptStartLine: 10 },
        } as unknown as QueryItemsResult["items"][number],
      ],
    }),
  );
  const client: SecretScanClientLike = {
    securityScan,
    connectorListStatus,
    queryItems,
  } as unknown as SecretScanClientLike;
  const progresses: Progress[] = [];
  const modal = vi.fn(
    async (_m: string, _d: string, ..._i: string[]) => "Scan Code Only" as string | undefined,
  );
  const pick = vi.fn(
    async (items: readonly PickItem<unknown>[], _o: { placeHolder: string }) =>
      items[0] as PickItem<unknown> | undefined,
  );
  const info = vi.fn(async (_m: string, ..._i: string[]) => undefined as string | undefined);
  const error = vi.fn(async (_m: string, ..._i: string[]) => undefined as string | undefined);
  const open = vi.fn(async (_t: string, _c: string) => {});
  const openFileAt = vi.fn(async (_p: string, _l: number) => {});
  const openExternal = vi.fn(async (_u: string) => {});
  const log = vi.fn((_m: string) => {});
  let realpathMap: (p: string) => string | undefined = (p) => p;
  let folders: readonly string[] = [ROOT];
  const timers: Array<{ ms: number; fire: () => void; disposed: boolean }> = [];
  const timer = vi.fn((ms: number) => {
    let fire: () => void = () => {};
    const elapsed = new Promise<void>((r) => {
      fire = r;
    });
    const entry = { ms, fire, disposed: false };
    timers.push(entry);
    return {
      elapsed,
      dispose: () => {
        entry.disposed = true;
      },
    };
  });
  const deps: SecretScanDeps = {
    client: () => client,
    latch: createUnsupportedLatch(),
    scansInBackground: async () => false,
    modal,
    pick: pick as unknown as SecretScanDeps["pick"],
    withProgress: async (title, body) => {
      const p: Progress = { title, cancellable: false, reports: [] };
      progresses.push(p);
      return await body((m) => p.reports.push(m));
    },
    withCancellableProgress: async (title, body) => {
      const listeners: Array<() => void> = [];
      const p: Progress = {
        title,
        cancellable: true,
        reports: [],
        cancel: () => {
          for (const l of listeners) l();
        },
      };
      progresses.push(p);
      return await body(
        {
          onCancellationRequested: (cb) => {
            listeners.push(cb);
            return { dispose: () => {} };
          },
        },
        (m) => p.reports.push(m),
      );
    },
    open,
    info,
    error,
    openFileAt,
    openExternal,
    folders: () => folders,
    realpath: async (p) => realpathMap(p),
    safeUrl: (u) => (u.startsWith("https://") ? u : undefined),
    now: () => 2_000_000,
    log,
    macrotask: () => new Promise((r) => setTimeout(r, 0)),
    timer,
    ...over,
  };
  return {
    deps,
    client,
    securityScan,
    connectorListStatus,
    queryItems,
    progresses,
    modal,
    pick,
    info,
    error,
    open,
    openFileAt,
    openExternal,
    log,
    cancelFn,
    setDone: (d: Promise<SecurityScanOutcome>) => {
      done = d;
    },
    setRealpath: (f: (p: string) => string | undefined) => {
      realpathMap = f;
    },
    setFolders: (f: readonly string[]) => {
      folders = f;
    },
    timer,
    timers,
  };
}

export function allMessages(fn: { mock: { calls: unknown[][] } }): string[] {
  return fn.mock.calls.map((c) => String(c[0]));
}
