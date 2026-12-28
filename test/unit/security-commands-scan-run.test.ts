// A running scan: the wait, the summary, errors and the log.

import { SecurityScanError, type SecurityScanOutcome } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import { createSecretScan, SCAN_TIMEOUT_MS } from "../../src/security/commands.js";
import {
  allMessages,
  finding,
  MATCH,
  make,
  outcome,
  SNIPPET,
} from "./helpers/security-commands-harness.js";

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

  test.each(["IPC connection closed", "IPC write failed: transport not connected"])(
    "%s says that the connection closed",
    async (message) => {
      const t = make();
      t.setDone(Promise.reject(new Error(message)));
      await createSecretScan(t.deps).scan();
      expect(t.error).toHaveBeenCalledWith("The connection to the Gateway closed during the scan.");
    },
  );

  test.each([
    ["a SecurityScanError", new SecurityScanError("j1", -32000, "disk\nfull")],
    ["any other error", new Error("disk\nfull")],
  ])("%s says The scan failed: <message>", async (_name, error) => {
    const t = make();
    t.setDone(Promise.reject(error));
    await createSecretScan(t.deps).scan();
    expect(t.error).toHaveBeenCalledWith("The scan failed: disk full");
  });

  test("a report that cannot be opened is logged; the scan still says what it found", async () => {
    const t = make();
    t.open.mockRejectedValueOnce(new Error("no\ntab"));
    await createSecretScan(t.deps).scan();
    expect(allMessages(t.log)).toContain("secret scan: opening the tab failed: no tab");
    expect(allMessages(t.info).at(-1)).toBe("Secret scan of code (filesystem): 1 likely secret.");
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
