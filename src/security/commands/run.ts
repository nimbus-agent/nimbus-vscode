// One scan: the request, the wait that can be cancelled, the file lookup, and
// what a failure is called.

import {
  SECURITY_SCAN_RUNNING,
  SecurityScanError,
  type SecurityScanHandle,
  type SecurityScanOutcome,
} from "@nimbus-dev/client";
import { oneLine } from "../../markdown-text.js";
import { isMethodNotFound } from "../../rpc-errors.js";
import type { FindingLocation, LocatedFinding } from "../findings.js";
import { locateFindings } from "../locate.js";
import { resolveFindingFile } from "../open-finding.js";
import {
  dropSnippets,
  type ScanFinding,
  type ScanScope,
  scopeLabel,
  scopeParams,
} from "../scope.js";
import type { SecretScanClientLike, SecretScanDeps } from "./deps.js";

export const SCAN_TIMEOUT_MS = 600_000;
export const SCAN_LATCH_METHOD = "security.scan";

const NO_SCAN = "This Gateway has no secret scan";
const ALREADY_FINISHED = "The scan had already finished.";
const COULD_NOT_STOP = "The scan could not be stopped, so it ran to the end.";
const TIMEOUT =
  "The editor stopped waiting after 10 minutes. The Gateway may still be scanning; its result will not reach this window. Try a narrower source.";
const CLOSED = "The connection to the Gateway closed during the scan.";
const OTHER_SCAN =
  "Another secret scan is already running on this Gateway. Try again when it finishes.";
const LOOKING_UP = "Looking up file locations…";

/** True when `done` has settled (either way) within one macrotask. */
export async function doneAlreadySettled(
  done: Promise<unknown>,
  macrotask: () => Promise<void>,
): Promise<boolean> {
  return await Promise.race([
    done.then(
      () => true,
      () => true,
    ),
    macrotask().then(() => false),
  ]);
}

/**
 * The editor's own 10-minute bound ran out after the Gateway acknowledged the
 * scan. `timeoutMs` bounds only the start reply; after it, `done` waits on the
 * job's terminal event, which an open connection may never deliver.
 */
class ScanWaitTimeout extends Error {
  constructor() {
    super("the secret scan's 10-minute wait ran out");
    this.name = "ScanWaitTimeout";
  }
}

const EXPIRED = Symbol("expired");

export type Ran = { outcome: SecurityScanOutcome; rows: LocatedFinding[] };

/** Where the scan's progress is shown, swapped when the notification is. */
type Progress = { report: (msg: string) => void };

/** What a cancel request came to: stopped, too late, or the cancel RPC itself failed. */
type CancelAnswer = "stopped" | "finished" | "failed";

export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The match's own line, when the Gateway sent one, in place of where its excerpt begins. */
function withExactLine(location: FindingLocation, finding: ScanFinding): FindingLocation {
  const { line } = finding;
  if (location.kind !== "code" || typeof line !== "number") return location;
  if (!Number.isSafeInteger(line) || line < 1) return location;
  return { ...location, startLine: line, exact: true };
}

async function locate(
  deps: SecretScanDeps,
  client: SecretScanClientLike,
  outcome: SecurityScanOutcome,
): Promise<Ran> {
  const findings = dropSnippets(outcome.findings);
  const locations = await locateFindings(findings, client);
  const folders = deps.folders();
  const rows: LocatedFinding[] = [];
  for (const [i, finding] of findings.entries()) {
    const location = withExactLine(locations[i] ?? { kind: "none" }, finding);
    const openable =
      location.kind === "code" &&
      (await resolveFindingFile(location, folders, deps.realpath)) !== undefined;
    rows.push({ finding, location, openable });
  }
  return { outcome: { ...outcome, findings: [] }, rows };
}

/**
 * A scan still running once its job id is known: the notification can offer
 * Cancel. `deadline` is what is left of SCAN_TIMEOUT_MS from the scan's start;
 * a Cancel's reply does not extend it.
 */
async function waitCancellable(
  deps: SecretScanDeps,
  client: SecretScanClientLike,
  handle: SecurityScanHandle,
  wait: { label: string; deadline: number; progress: Progress },
): Promise<Ran> {
  let asked: Promise<CancelAnswer> | undefined;
  const waited = await deps.withCancellableProgress(
    `Scanning ${oneLine(wait.label)} for secrets — Cancel stops the scan.`,
    async (token, report) => {
      // The handle reports through whichever notification is showing.
      wait.progress.report = report;
      const sub = token.onCancellationRequested(() => {
        asked ??= handle.cancel().then(
          (stopped): CancelAnswer => (stopped ? "stopped" : "finished"),
          (): CancelAnswer => "failed",
        );
      });
      const timer = deps.timer(Math.max(0, wait.deadline - deps.now()));
      const expired = timer.elapsed.then((): typeof EXPIRED => EXPIRED);
      try {
        const o = await Promise.race([handle.done, expired]);
        if (o === EXPIRED) return undefined;
        const answer = asked === undefined ? undefined : await Promise.race([asked, expired]);
        return { outcome: o, cancelled: answer === EXPIRED ? undefined : answer };
      } finally {
        timer.dispose();
        sub.dispose();
      }
    },
  );
  if (waited === undefined) {
    // Best effort: the Gateway may stop the job; whether it does, nothing waits on it.
    if (asked === undefined) void handle.cancel().catch(() => false);
    throw new ScanWaitTimeout();
  }
  const { outcome, cancelled } = waited;
  if (cancelled === "finished") void deps.info(ALREADY_FINISHED);
  if (cancelled === "failed") void deps.info(COULD_NOT_STOP);
  // A notification cannot become non-cancellable, so the lookup gets its own.
  return await deps.withProgress(LOOKING_UP, () => locate(deps, client, outcome));
}

export async function run(
  deps: SecretScanDeps,
  client: SecretScanClientLike,
  scope: ScanScope,
  background: boolean,
): Promise<Ran> {
  const label = scopeLabel(scope);
  const started = deps.now();
  const progress: Progress = { report: () => {} };
  const first = await deps.withProgress(
    `Scanning ${oneLine(label)} for secrets${background ? "…" : " — Nimbus is paused until this finishes"}`,
    async (r) => {
      progress.report = r;
      const handle = await client.securityScan(scopeParams(scope), {
        onProgress: (p) => progress.report(`${p.scanned} of ${p.total} items`),
        timeoutMs: SCAN_TIMEOUT_MS,
      });
      if (!(await doneAlreadySettled(handle.done, deps.macrotask))) {
        return { kind: "pending" as const, handle };
      }
      const outcome = await handle.done;
      r(LOOKING_UP);
      return { kind: "ran" as const, ran: await locate(deps, client, outcome) };
    },
  );
  if (first.kind === "ran") return first.ran;
  return waitCancellable(deps, client, first.handle, {
    label,
    deadline: started + SCAN_TIMEOUT_MS,
    progress,
  });
}

export async function reportScanFailure(deps: SecretScanDeps, e: unknown): Promise<void> {
  if (isMethodNotFound(e)) {
    deps.latch.set(SCAN_LATCH_METHOD, NO_SCAN);
    deps.log("secret scan: this Gateway has no security.scan");
    await deps.error(NO_SCAN);
    return;
  }
  if (errText(e).startsWith(SECURITY_SCAN_RUNNING)) {
    deps.log("secret scan: refused, another scan is running");
    await deps.info(OTHER_SCAN);
    return;
  }
  if (e instanceof SecurityScanError) {
    deps.log(`secret scan: failed with code ${e.code}`);
    await deps.error(`The scan failed: ${oneLine(e.message)}`);
    return;
  }
  if (e instanceof ScanWaitTimeout) {
    deps.log("secret scan: gave up waiting after 10 minutes");
    await deps.error(TIMEOUT);
    return;
  }
  const message = errText(e);
  // These prefixes are the messages @nimbus-dev/client's ipc-transport.js
  // throws; the client exports no error classes for them.
  if (message.startsWith("IPC request timed out after")) {
    deps.log("secret scan: timed out waiting for the Gateway");
    await deps.error(TIMEOUT);
    return;
  }
  if (
    message.startsWith("IPC connection closed") ||
    message.startsWith("IPC write failed: transport not connected")
  ) {
    deps.log("secret scan: the connection closed");
    await deps.error(CLOSED);
    return;
  }
  deps.log("secret scan: failed");
  await deps.error(`The scan failed: ${oneLine(message)}`);
}
