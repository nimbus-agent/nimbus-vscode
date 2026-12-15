import { join, resolve } from "node:path";
import {
  type ConnectorSyncStatus,
  type SecurityFinding,
  SecurityScanError,
  type SecurityScanHandle,
  type SecurityScanOptions,
  type SecurityScanOutcome,
  type SecurityScanParams,
} from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";

import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import {
  createSecretScan,
  doneAlreadySettled,
  type PickItem,
  QUICK_PICK_SEPARATOR,
  SCAN_TIMEOUT_MS,
  type SecretScanClientLike,
  type SecretScanDeps,
} from "../../src/security/commands.js";
import type { LocatedFinding } from "../../src/security/findings.js";
import type { QueryItemsParams, QueryItemsResult } from "../../src/security/locate.js";

const ROOT = resolve("/w/repo");
const SNIPPET = "SENTINEL-SNIPPET-7f3a";
const MATCH = "SENTINEL-MATCH-91bc";

function finding(over: Partial<SecurityFinding> = {}): SecurityFinding {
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

function outcome(findings: SecurityFinding[], over: Partial<SecurityScanOutcome> = {}) {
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

function make(over: Partial<SecretScanDeps> = {}) {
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

function allMessages(fn: { mock: { calls: unknown[][] } }): string[] {
  return fn.mock.calls.map((c) => String(c[0]));
}

describe("doneAlreadySettled", () => {
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));
  test("a resolved done is settled", async () => {
    expect(await doneAlreadySettled(Promise.resolve(1), tick)).toBe(true);
  });
  test("a rejected done is settled, and its rejection is handled", async () => {
    expect(await doneAlreadySettled(Promise.reject(new Error("x")), tick)).toBe(true);
  });
  test("a pending done is not", async () => {
    expect(await doneAlreadySettled(new Promise(() => {}), tick)).toBe(false);
  });
});

describe("scan: before the modal", () => {
  test("disconnected says so, and asks nothing", async () => {
    const t = make({ client: () => undefined });
    await createSecretScan(t.deps).scan();
    expect(t.error).toHaveBeenCalledWith("Nimbus: not connected to the Gateway.");
    expect(t.modal).not.toHaveBeenCalled();
  });

  test("a latched -32601 says so before the modal", async () => {
    const t = make();
    t.securityScan.mockRejectedValueOnce(Object.assign(new Error("nope"), { code: -32601 }));
    const s = createSecretScan(t.deps);
    await s.scan();
    expect(t.error).toHaveBeenCalledWith("This Gateway has no secret scan");
    t.modal.mockClear();
    t.error.mockClear();
    await s.scan();
    expect(t.error).toHaveBeenCalledWith("This Gateway has no secret scan");
    expect(t.modal).not.toHaveBeenCalled();
  });

  test("a second scan while one runs is refused", async () => {
    const t = make();
    let release: () => void = () => {};
    t.modal.mockImplementationOnce(
      () =>
        new Promise((r) => {
          release = () => r("Scan Code Only");
        }),
    );
    const s = createSecretScan(t.deps);
    const first = s.scan();
    await s.scan();
    expect(t.info).toHaveBeenCalledWith("A scan is already running.");
    release();
    await first;
  });

  test.each([
    ["success", () => Promise.resolve(outcome([]))],
    ["a SecurityScanError", () => Promise.reject(new SecurityScanError("j1", -32000, "bad"))],
    ["a timeout", () => Promise.reject(new Error("IPC request timed out after 600000ms: x"))],
  ])("the lock is released after %s", async (_n, d) => {
    const t = make();
    const s = createSecretScan(t.deps);
    t.setDone(d());
    await s.scan();
    t.setDone(Promise.resolve(outcome([])));
    await s.scan();
    expect(allMessages(t.info)).not.toContain("A scan is already running.");
    expect(t.securityScan).toHaveBeenCalledTimes(2);
  });

  test("the lock is released after a cancel at the modal", async () => {
    const t = make();
    t.modal.mockResolvedValueOnce(undefined);
    const s = createSecretScan(t.deps);
    await s.scan();
    await s.scan();
    expect(t.securityScan).toHaveBeenCalledTimes(1);
    expect(allMessages(t.info)).not.toContain("A scan is already running.");
  });
});

describe("scan: the modal and the scope", () => {
  test("the modal says the spec's text and offers three scopes", async () => {
    const t = make();
    await createSecretScan(t.deps).scan();
    const [m, d, ...items] = t.modal.mock.calls[0] as unknown as [string, string, ...string[]];
    expect(m).toBe("Scan the Nimbus index for secrets?");
    expect(d).toBe(
      "This reads what Nimbus has indexed — synced copies, not your working tree. Until it finishes, the Nimbus Gateway answers nothing else: this window's panels, other editors, the CLI and syncs all wait, and the scan cannot be stopped once started. Scanning code only is the fastest.",
    );
    expect(items).toEqual(["Scan Code Only", "Choose a Source…", "Scan Everything"]);
  });

  test("Scan Code Only sends { service: filesystem }; Scan Everything sends {}", async () => {
    const t = make();
    const s = createSecretScan(t.deps);
    await s.scan();
    t.modal.mockResolvedValueOnce("Scan Everything");
    await s.scan();
    expect(t.securityScan.mock.calls[0]?.[0]).toEqual({ service: "filesystem" });
    expect(t.securityScan.mock.calls[1]?.[0]).toEqual({});
  });

  test("Choose a Source… sends the picked source, each with its item count", async () => {
    const t = make();
    t.modal.mockResolvedValueOnce("Choose a Source…");
    t.pick.mockImplementationOnce(async (items) => items[1]);
    await createSecretScan(t.deps).scan();
    const items = t.pick.mock.calls[0]?.[0] ?? [];
    expect(items.map((i) => i.label)).toContain("github");
    expect(items.find((i) => i.label === "github")?.description).toBe("12 items");
    expect(t.securityScan.mock.calls[0]?.[0]).toEqual({ service: "slack" });
  });

  test("a failed connectorListStatus offers only code and everything", async () => {
    const t = make();
    t.modal.mockResolvedValueOnce("Choose a Source…");
    t.connectorListStatus.mockRejectedValueOnce(new Error("down"));
    t.pick.mockImplementationOnce(async (items) => items[1]);
    await createSecretScan(t.deps).scan();
    const items = t.pick.mock.calls[0]?.[0] ?? [];
    expect(items.map((i) => i.label)).toEqual(["Code (filesystem)", "Everything"]);
    expect(t.securityScan.mock.calls[0]?.[0]).toEqual({});
  });

  test("dismissing the source pick scans nothing", async () => {
    const t = make();
    t.modal.mockResolvedValueOnce("Choose a Source…");
    t.pick.mockResolvedValueOnce(undefined);
    await createSecretScan(t.deps).scan();
    expect(t.securityScan).not.toHaveBeenCalled();
  });

  test("params never carry extended", async () => {
    const t = make();
    await createSecretScan(t.deps).scan();
    expect(t.securityScan.mock.calls[0]?.[0]).not.toHaveProperty("extended");
  });
});

describe("scan: running", () => {
  test("securityScan gets onProgress and a 10-minute timeout; progress reports N of M", async () => {
    const t = make();
    await createSecretScan(t.deps).scan();
    const opts = t.securityScan.mock.calls[0]?.[1];
    expect(opts?.timeoutMs).toBe(600000);
    expect(SCAN_TIMEOUT_MS).toBe(600_000);
    expect(typeof opts?.onProgress).toBe("function");
    expect(t.progresses[0]?.title).toBe(
      "Scanning code (filesystem) for secrets — Nimbus is paused until this finishes",
    );
    expect(t.progresses[0]?.reports).toContain("40 of 40 items");
  });

  test("12.7.4 path: no cancellable notification, the lookup in the same one, then the tab and Go to", async () => {
    const t = make();
    t.info.mockResolvedValueOnce(undefined);
    await createSecretScan(t.deps).scan();
    expect(t.progresses).toHaveLength(1);
    expect(t.progresses[0]?.cancellable).toBe(false);
    expect(t.progresses[0]?.reports).toContain("Looking up file locations…");
    expect(t.open).toHaveBeenCalledTimes(1);
    expect(t.open.mock.calls[0]?.[0]).toBe("Secret scan — code (filesystem).md");
    expect(t.open.mock.calls[0]?.[1]).toContain("near line 10");
    const last = t.info.mock.calls.at(-1) as unknown as string[];
    expect(last.slice(1)).toEqual(["Go to a Finding…"]);
  });

  test("Go to a Finding… on the completion message opens the picker", async () => {
    const t = make();
    t.info.mockResolvedValueOnce("Go to a Finding…");
    await createSecretScan(t.deps).scan();
    expect(t.pick).toHaveBeenCalledTimes(1);
  });

  test("a pending done opens a cancellable notification; the lookup gets a fresh one", async () => {
    const t = make();
    let resolve: (o: SecurityScanOutcome) => void = () => {};
    t.setDone(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const run = createSecretScan(t.deps).scan();
    await vi.waitFor(() => expect(t.progresses).toHaveLength(2));
    expect(t.progresses[1]).toMatchObject({
      title: "Scanning code (filesystem) for secrets — Cancel stops the scan.",
      cancellable: true,
    });
    resolve(outcome([finding()]));
    await run;
    expect(t.progresses).toHaveLength(3);
    expect(t.progresses[2]).toMatchObject({
      title: "Looking up file locations…",
      cancellable: false,
    });
    expect(t.open).toHaveBeenCalledTimes(1);
    expect(t.cancelFn).not.toHaveBeenCalled();
  });

  test("cancel → handle.cancel(); true → the tab is marked partial", async () => {
    const t = make();
    let resolve: (o: SecurityScanOutcome) => void = () => {};
    t.setDone(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const s = createSecretScan(t.deps);
    const run = s.scan();
    await vi.waitFor(() => expect(t.progresses).toHaveLength(2));
    t.progresses[1]?.cancel?.();
    expect(t.cancelFn).toHaveBeenCalledTimes(1);
    resolve(outcome([], { cancelled: true, items_scanned: 7 }));
    await run;
    expect(t.open.mock.calls[0]?.[1]).toContain("partial");
    expect(allMessages(t.info)).not.toContain("The scan had already finished.");
    // The lock is released after a cancel.
    t.setDone(Promise.resolve(outcome([])));
    await s.scan();
    expect(t.securityScan).toHaveBeenCalledTimes(2);
    expect(allMessages(t.info)).not.toContain("A scan is already running.");
  });

  test("cancel answered false → The scan had already finished.", async () => {
    const t = make();
    t.cancelFn.mockResolvedValueOnce(false);
    let resolve: (o: SecurityScanOutcome) => void = () => {};
    t.setDone(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const run = createSecretScan(t.deps).scan();
    await vi.waitFor(() => expect(t.progresses).toHaveLength(2));
    t.progresses[1]?.cancel?.();
    resolve(outcome([]));
    await run;
    expect(allMessages(t.info)).toContain("The scan had already finished.");
    expect(t.open).toHaveBeenCalledTimes(1);
  });

  test("cancel rejected → The scan could not be stopped, so it ran to the end.", async () => {
    const t = make();
    t.cancelFn.mockRejectedValueOnce(new Error("cancel failed"));
    let resolve: (o: SecurityScanOutcome) => void = () => {};
    t.setDone(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const run = createSecretScan(t.deps).scan();
    await vi.waitFor(() => expect(t.progresses).toHaveLength(2));
    t.progresses[1]?.cancel?.();
    resolve(outcome([]));
    await run;
    expect(allMessages(t.info)).toContain("The scan could not be stopped, so it ran to the end.");
    expect(allMessages(t.info)).not.toContain("The scan had already finished.");
    expect(t.open).toHaveBeenCalledTimes(1);
  });
});

describe("scan: the bounded wait after acknowledgement", () => {
  const TIMEOUT_TEXT =
    "The editor stopped waiting after 10 minutes. The Gateway may still be scanning; its result will not reach this window. Try a narrower source.";

  test("the wait is bounded by what is left of 10 minutes from the scan's start", async () => {
    let clock = 2_000_000;
    const t = make({ now: () => clock });
    t.securityScan.mockImplementationOnce(async () => {
      clock += 4_000;
      return { jobId: "j1", done: new Promise<SecurityScanOutcome>(() => {}), cancel: t.cancelFn };
    });
    const run = createSecretScan(t.deps).scan();
    await vi.waitFor(() => expect(t.timers).toHaveLength(1));
    expect(t.timers[0]?.ms).toBe(SCAN_TIMEOUT_MS - 4_000);
    t.timers[0]?.fire();
    await run;
    expect(t.error).toHaveBeenCalledWith(TIMEOUT_TEXT);
  });

  test("on expiry: best-effort cancel, the timeout message, no tab, the lock released", async () => {
    const t = make();
    t.cancelFn.mockRejectedValueOnce(new Error("cancel failed"));
    t.setDone(new Promise(() => {}));
    const s = createSecretScan(t.deps);
    const run = s.scan();
    await vi.waitFor(() => expect(t.timers).toHaveLength(1));
    t.timers[0]?.fire();
    await run;
    expect(t.cancelFn).toHaveBeenCalledTimes(1);
    expect(t.error).toHaveBeenCalledWith(TIMEOUT_TEXT);
    expect(t.open).not.toHaveBeenCalled();
    t.setDone(Promise.resolve(outcome([])));
    await s.scan();
    expect(t.securityScan).toHaveBeenCalledTimes(2);
    expect(allMessages(t.info)).not.toContain("A scan is already running.");
  });

  test("a Cancel whose reply never comes does not extend the wait", async () => {
    const t = make();
    t.cancelFn.mockImplementationOnce(() => new Promise<boolean>(() => {}));
    t.setDone(new Promise(() => {}));
    const run = createSecretScan(t.deps).scan();
    await vi.waitFor(() => expect(t.progresses).toHaveLength(2));
    t.progresses[1]?.cancel?.();
    t.timers[0]?.fire();
    await run;
    expect(t.error).toHaveBeenCalledWith(TIMEOUT_TEXT);
    expect(t.open).not.toHaveBeenCalled();
  });

  test("a result that arrived while the cancel reply hangs is shown at the deadline", async () => {
    const t = make();
    t.cancelFn.mockImplementationOnce(() => new Promise<boolean>(() => {}));
    let resolve: (o: SecurityScanOutcome) => void = () => {};
    t.setDone(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const run = createSecretScan(t.deps).scan();
    await vi.waitFor(() => expect(t.progresses).toHaveLength(2));
    t.progresses[1]?.cancel?.();
    resolve(outcome([], { cancelled: true }));
    await new Promise((r) => setTimeout(r, 0));
    t.timers[0]?.fire();
    await run;
    expect(t.open).toHaveBeenCalledTimes(1);
    expect(t.error).not.toHaveBeenCalled();
  });

  test("a scan that finishes in time disposes its timer", async () => {
    const t = make();
    let resolve: (o: SecurityScanOutcome) => void = () => {};
    t.setDone(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const run = createSecretScan(t.deps).scan();
    await vi.waitFor(() => expect(t.timers).toHaveLength(1));
    resolve(outcome([]));
    await run;
    expect(t.timers[0]?.disposed).toBe(true);
    expect(t.open).toHaveBeenCalledTimes(1);
  });
});

describe("scan: the summary", () => {
  test("a stopped scan with no findings says it stopped, and qualifies the result", async () => {
    const t = make();
    let resolve: (o: SecurityScanOutcome) => void = () => {};
    t.setDone(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const run = createSecretScan(t.deps).scan();
    await vi.waitFor(() => expect(t.progresses).toHaveLength(2));
    t.progresses[1]?.cancel?.();
    resolve(outcome([], { cancelled: true, items_scanned: 7 }));
    await run;
    expect(allMessages(t.info)).toContain(
      "Secret scan of code (filesystem) was stopped before it finished: no likely secrets in the items it checked.",
    );
  });

  test("a completed scan with no findings keeps today's wording", async () => {
    const t = make();
    t.setDone(Promise.resolve(outcome([])));
    await createSecretScan(t.deps).scan();
    expect(allMessages(t.info)).toContain("Secret scan of code (filesystem): no likely secrets.");
  });
});

describe("scan: errors", () => {
  test("a timeout says the spec's 10-minute message", async () => {
    const t = make();
    t.securityScan.mockRejectedValueOnce(
      new Error("IPC request timed out after 600000ms: security.scan"),
    );
    await createSecretScan(t.deps).scan();
    expect(t.error).toHaveBeenCalledWith(
      "The editor stopped waiting after 10 minutes. The Gateway may still be scanning; its result will not reach this window. Try a narrower source.",
    );
    expect(t.open).not.toHaveBeenCalled();
  });

  test("the connection closing says so", async () => {
    const t = make();
    t.setDone(Promise.reject(new Error("IPC connection closed")));
    await createSecretScan(t.deps).scan();
    expect(t.error).toHaveBeenCalledWith("The connection to the Gateway closed during the scan.");
  });

  test("a SecurityScanError says The scan failed: <message>", async () => {
    const t = make();
    t.setDone(Promise.reject(new SecurityScanError("j1", -32000, "disk\nfull")));
    await createSecretScan(t.deps).scan();
    expect(t.error).toHaveBeenCalledWith("The scan failed: disk full");
  });
});

describe("scan: the log", () => {
  test("gets counts only — no snippet, no match", async () => {
    const t = make();
    t.setDone(
      Promise.resolve(
        outcome([
          finding(),
          finding({ type: "message", url: "https://x/1", external_id: "e2", item_id: "i2" }),
        ]),
      ),
    );
    await createSecretScan(t.deps).scan();
    expect(t.log).toHaveBeenCalled();
    for (const [m] of t.log.mock.calls) {
      expect(m).not.toContain(SNIPPET);
      expect(m).not.toContain(MATCH);
    }
    expect(JSON.stringify(t.open.mock.calls)).not.toContain(SNIPPET);
  });
});

describe("goTo", () => {
  test("with no scan says to run one first", async () => {
    const t = make();
    await createSecretScan(t.deps).goTo();
    expect(t.info).toHaveBeenCalledWith("Run Scan the Index for Secrets first.");
    expect(t.pick).not.toHaveBeenCalled();
  });

  test("after a scan with no findings says so, rather than opening an empty pick", async () => {
    const { t, s } = await scanned([]);
    await s.goTo();
    expect(t.info).toHaveBeenCalledWith(
      "The last scan of code (filesystem) found no likely secrets.",
    );
    expect(t.pick).not.toHaveBeenCalled();
  });

  test("after a stopped scan with no findings says it stopped before it finished", async () => {
    const t = make();
    t.setDone(Promise.resolve({ ...outcome([]), cancelled: true }));
    const s = createSecretScan(t.deps);
    await s.scan();
    t.info.mockClear();
    await s.goTo();
    expect(t.info).toHaveBeenCalledWith(
      "The last scan of code (filesystem) was stopped before it finished: no likely secrets in the items it checked.",
    );
  });

  async function scanned(
    findings: SecurityFinding[],
    t = make(),
  ): Promise<{ t: ReturnType<typeof make>; s: ReturnType<typeof createSecretScan> }> {
    t.setDone(Promise.resolve(outcome(findings)));
    t.queryItems.mockImplementation(async () => ({
      items: [
        {
          indexPrimaryKey: "filesystem:e1",
          rawMeta: { repoRoot: ROOT, file: "src/config.ts", excerptStartLine: 10 },
        },
        {
          indexPrimaryKey: "filesystem:e3",
          rawMeta: { repoRoot: resolve("/elsewhere"), file: "a.ts", excerptStartLine: 2 },
        },
      ] as unknown as QueryItemsResult["items"],
    }));
    const s = createSecretScan(t.deps);
    await s.scan();
    t.info.mockClear();
    t.pick.mockClear();
    return { t, s };
  }

  const MIXED = [
    finding({ title: "outside", external_id: "e3", item_id: "i3" }),
    finding({ title: "inside" }),
    finding({ title: "linked", type: "message", url: "https://x/1", external_id: "e2" }),
    finding({ title: "unlinked", type: "message", url: null, external_id: "e4" }),
  ];

  test("openable items first, then a separator, then the rest with their reason", async () => {
    const { t, s } = await scanned(MIXED);
    t.pick.mockResolvedValueOnce(undefined);
    await s.goTo();
    const items = (t.pick.mock.calls[0]?.[0] ?? []) as PickItem<LocatedFinding>[];
    const sep = items.findIndex((i) => i.kind === QUICK_PICK_SEPARATOR);
    expect(sep).toBeGreaterThan(0);
    const before = items.slice(0, sep).map((i) => i.label);
    const after = items.slice(sep + 1);
    expect(before.sort()).toEqual(["inside", "linked"]);
    expect(after.map((i) => i.label).sort()).toEqual(["outside", "unlinked"]);
    expect(after.find((i) => i.label === "outside")?.detail).toBe("not in this window");
    expect(after.find((i) => i.label === "unlinked")?.detail).toBe("no link");
    expect(items.find((i) => i.label === "inside")?.description).toContain("src/config.ts:10");
  });

  test("an openable code finding is re-checked at the click and opened at the zero-based line", async () => {
    const { t, s } = await scanned(MIXED);
    t.pick.mockImplementationOnce(async (items) => items.find((i) => i.label === "inside"));
    await s.goTo();
    expect(t.openFileAt).toHaveBeenCalledWith(join(ROOT, "src", "config.ts"), 9);
  });

  test("a realpath that now leads outside opens nothing and says why", async () => {
    const { t, s } = await scanned(MIXED);
    t.setRealpath((p) => (p.endsWith("config.ts") ? resolve("/etc/passwd") : p));
    t.pick.mockImplementationOnce(async (items) => items.find((i) => i.label === "inside"));
    await s.goTo();
    expect(t.openFileAt).not.toHaveBeenCalled();
    expect(t.info).toHaveBeenCalledTimes(1);
  });

  test("a code finding outside the window at scan time opens once its repository is added", async () => {
    const { t, s } = await scanned(MIXED);
    t.setFolders([ROOT, resolve("/elsewhere")]);
    t.pick.mockImplementationOnce(async (items) => items.find((i) => i.label === "outside"));
    await s.goTo();
    expect(t.openFileAt).toHaveBeenCalledWith(join(resolve("/elsewhere"), "a.ts"), 1);
    expect(t.info).not.toHaveBeenCalled();
  });

  test("a code finding still outside the window says so and opens nothing", async () => {
    const { t, s } = await scanned(MIXED);
    t.pick.mockImplementationOnce(async (items) => items.find((i) => i.label === "outside"));
    await s.goTo();
    expect(t.info).toHaveBeenCalledWith("not in this window");
    expect(t.openFileAt).not.toHaveBeenCalled();
  });

  test("a non-openable pick shows its reason and opens nothing", async () => {
    const { t, s } = await scanned(MIXED);
    t.pick.mockImplementationOnce(async (items) => items.find((i) => i.label === "unlinked"));
    await s.goTo();
    expect(t.info).toHaveBeenCalledWith("no link");
    expect(t.openFileAt).not.toHaveBeenCalled();
    expect(t.openExternal).not.toHaveBeenCalled();
  });

  test("a URL item opens the safeUrl result externally", async () => {
    const { t, s } = await scanned(MIXED);
    t.pick.mockImplementationOnce(async (items) => items.find((i) => i.label === "linked"));
    await s.goTo();
    expect(t.openExternal).toHaveBeenCalledWith("https://x/1");
  });

  test("labels are one line", async () => {
    const { t, s } = await scanned([finding({ title: "a\nb" })]);
    t.pick.mockResolvedValueOnce(undefined);
    await s.goTo();
    const items = t.pick.mock.calls[0]?.[0] ?? [];
    expect(items[0]?.label).toBe("a b");
  });
});
