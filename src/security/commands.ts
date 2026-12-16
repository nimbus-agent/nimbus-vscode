// Nimbus: Scan the Index for Secrets…  and  Nimbus: Go to Secret Finding…
// Over injected deps: the real modal, progress and openers come from
// extension.ts. No model is reached and nothing leaves the machine, so this
// sits outside the pre-flight gate; the Gateway writes its own audit row.
//
// `context_snippet` is dropped the moment the outcome arrives (dropSnippets),
// and the log gets counts only — never a title, a match or a snippet.

import {
  type ConnectorSyncStatus,
  SecurityScanError,
  type SecurityScanHandle,
  type SecurityScanOptions,
  type SecurityScanOutcome,
  type SecurityScanParams,
} from "@nimbus-dev/client";

import { oneLine } from "../markdown-text.js";
import { isMethodNotFound, type UnsupportedLatch } from "../rpc-errors.js";
import type { CancellationTokenLike, QuickPickItemLike } from "../vscode-shim.js";
import {
  type FindingLocation,
  type LocatedFinding,
  renderScan,
  scanTitle,
  sortFindings,
  unknownLocationText,
} from "./findings.js";
import { type LocateClientLike, locateFindings } from "./locate.js";
import { resolveFindingFile } from "./open-finding.js";
import { dropSnippets, type ScanScope, scopeLabel, scopeParams, sourceScopes } from "./scope.js";

export const SCAN_TIMEOUT_MS = 600_000;
export const SCAN_LATCH_METHOD = "security.scan";
/** vscode.QuickPickItemKind.Separator. */
export const QUICK_PICK_SEPARATOR = -1;

export type PickItem<T> = QuickPickItemLike & { value?: T };

export interface SecretScanClientLike extends LocateClientLike {
  securityScan(params: SecurityScanParams, opts: SecurityScanOptions): Promise<SecurityScanHandle>;
  connectorListStatus(): Promise<ConnectorSyncStatus[]>;
}

export interface SecretScanDeps {
  client(): SecretScanClientLike | undefined;
  latch: UnsupportedLatch;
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

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const NO_SCAN = "This Gateway has no secret scan";
const ALREADY_RUNNING = "A scan is already running.";
const ALREADY_FINISHED = "The scan had already finished.";
const COULD_NOT_STOP = "The scan could not be stopped, so it ran to the end.";
const TIMEOUT =
  "The editor stopped waiting after 10 minutes. The Gateway may still be scanning; its result will not reach this window. Try a narrower source.";
const CLOSED = "The connection to the Gateway closed during the scan.";
const NO_RECORD = "Run Scan the Index for Secrets first.";
const LOOKING_UP = "Looking up file locations…";
const GO_TO = "Go to a Finding…";
const MOVED =
  "That file no longer resolves inside this window's folders, so it was not opened. Run the scan again.";

const MODAL_TITLE = "Scan the Nimbus index for secrets?";
const MODAL_DETAIL =
  "This reads what Nimbus has indexed — synced copies, not your working tree. Until it finishes, the Nimbus Gateway answers nothing else: this window's panels, other editors, the CLI and syncs all wait, and the scan cannot be stopped once started. Scanning code only is the fastest.";
const CODE_ONLY = "Scan Code Only";
const CHOOSE = "Choose a Source…";
const EVERYTHING = "Scan Everything";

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

type ScanRecord = { scope: ScanScope; rows: LocatedFinding[]; stopped: boolean };

type Ran = { outcome: SecurityScanOutcome; rows: LocatedFinding[] };

/** What a cancel request came to: stopped, too late, or the cancel RPC itself failed. */
type CancelAnswer = "stopped" | "finished" | "failed";

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

const NOT_IN_WINDOW = "not in this window";

/**
 * Why a row cannot be opened here; `undefined` when it can. For a code finding
 * this is the scan-time answer and only orders the picker: the click resolves
 * the file again.
 */
function reasonFor(
  row: LocatedFinding,
  safeUrl: (u: string) => string | undefined,
): string | undefined {
  const loc = row.location;
  switch (loc.kind) {
    case "code":
      return row.openable ? undefined : NOT_IN_WINDOW;
    case "unknown":
      return unknownLocationText(loc.reason);
    case "none":
      return row.finding.url !== null && safeUrl(row.finding.url) !== undefined
        ? undefined
        : "no link";
  }
}

function whereText(loc: FindingLocation, service: string): string {
  return loc.kind === "code" ? `${oneLine(loc.file)}:${loc.startLine}` : oneLine(service);
}

export function createSecretScan(deps: SecretScanDeps): {
  scan(): Promise<void>;
  goTo(): Promise<void>;
} {
  let running = false;
  let last: ScanRecord | undefined;

  async function chooseScope(client: SecretScanClientLike): Promise<ScanScope | undefined> {
    const answer = await deps.modal(MODAL_TITLE, MODAL_DETAIL, CODE_ONLY, CHOOSE, EVERYTHING);
    if (answer === CODE_ONLY) return { kind: "code" };
    if (answer === EVERYTHING) return { kind: "all" };
    if (answer !== CHOOSE) return undefined;
    let sources: ScanScope[] = [];
    try {
      sources = sourceScopes(await client.connectorListStatus());
    } catch (e) {
      deps.log(`secret scan: connectorListStatus failed: ${oneLine(errText(e))}`);
    }
    const everything: PickItem<ScanScope> = { label: "Everything", value: { kind: "all" } };
    const items: PickItem<ScanScope>[] =
      sources.length === 0
        ? [{ label: "Code (filesystem)", value: { kind: "code" } }, everything]
        : [
            ...sources.map(
              (s): PickItem<ScanScope> => ({
                label: oneLine(scopeLabel(s)),
                description: s.kind === "source" ? plural(s.items, "item", "items") : "",
                value: s,
              }),
            ),
            { label: "", kind: QUICK_PICK_SEPARATOR },
            everything,
          ];
    const picked = await deps.pick(items, { placeHolder: "Choose a source to scan for secrets" });
    return picked?.value;
  }

  async function locate(client: SecretScanClientLike, outcome: SecurityScanOutcome): Promise<Ran> {
    const findings = dropSnippets(outcome.findings);
    const locations = await locateFindings(findings, client);
    const folders = deps.folders();
    const rows: LocatedFinding[] = [];
    for (const [i, finding] of findings.entries()) {
      const location: FindingLocation = locations[i] ?? { kind: "none" };
      const openable =
        location.kind === "code" &&
        (await resolveFindingFile(location, folders, deps.realpath)) !== undefined;
      rows.push({ finding, location, openable });
    }
    return { outcome: { ...outcome, findings: [] }, rows };
  }

  async function run(client: SecretScanClientLike, scope: ScanScope): Promise<Ran> {
    const label = scopeLabel(scope);
    const started = deps.now();
    let report: (msg: string) => void = () => {};
    const first = await deps.withProgress(
      `Scanning ${oneLine(label)} for secrets — Nimbus is paused until this finishes`,
      async (r) => {
        report = r;
        const handle = await client.securityScan(scopeParams(scope), {
          onProgress: (p) => report(`${p.scanned} of ${p.total} items`),
          timeoutMs: SCAN_TIMEOUT_MS,
        });
        if (!(await doneAlreadySettled(handle.done, deps.macrotask))) {
          return { kind: "pending" as const, handle };
        }
        const outcome = await handle.done;
        r(LOOKING_UP);
        return { kind: "ran" as const, ran: await locate(client, outcome) };
      },
    );
    if (first.kind === "ran") return first.ran;

    // The job id arrived while the scan was still running: a cancel can work.
    // Bounded by what is left of SCAN_TIMEOUT_MS from the scan's start; a
    // Cancel's reply does not extend it.
    const { handle } = first;
    let asked: Promise<CancelAnswer> | undefined;
    const waited = await deps.withCancellableProgress(
      `Scanning ${oneLine(label)} for secrets — Cancel stops the scan.`,
      async (token, r) => {
        report = r;
        const sub = token.onCancellationRequested(() => {
          asked ??= handle.cancel().then(
            (stopped): CancelAnswer => (stopped ? "stopped" : "finished"),
            (): CancelAnswer => "failed",
          );
        });
        const timer = deps.timer(Math.max(0, started + SCAN_TIMEOUT_MS - deps.now()));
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
    return await deps.withProgress(LOOKING_UP, () => locate(client, outcome));
  }

  async function fail(e: unknown): Promise<void> {
    if (isMethodNotFound(e)) {
      deps.latch.set(SCAN_LATCH_METHOD, NO_SCAN);
      deps.log("secret scan: this Gateway has no security.scan");
      await deps.error(NO_SCAN);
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

  async function scan(): Promise<void> {
    if (running) {
      await deps.info(ALREADY_RUNNING);
      return;
    }
    const latched = deps.latch.get(SCAN_LATCH_METHOD);
    if (latched !== undefined) {
      await deps.error(oneLine(latched));
      return;
    }
    if (deps.client() === undefined) {
      await deps.error(NOT_CONNECTED);
      return;
    }
    running = true;
    try {
      await scanLocked();
    } finally {
      running = false;
    }
  }

  async function scanLocked(): Promise<void> {
    const before = deps.client();
    if (before === undefined) return;
    const scope = await chooseScope(before);
    if (scope === undefined) return;
    // The modal may have stood open across a reconnect.
    const client = deps.client();
    if (client === undefined) {
      await deps.error(NOT_CONNECTED);
      return;
    }
    let ran: Ran;
    try {
      ran = await run(client, scope);
    } catch (e) {
      await fail(e);
      return;
    }
    const o = ran.outcome;
    const codeRows = ran.rows.filter((r) => r.location.kind === "code").length;
    const openable = ran.rows.filter((r) => r.openable).length;
    deps.log(
      `secret scan: ${o.items_scanned} items, ${o.findings_count} findings, ${o.muted_count} muted, ${codeRows} located, ${openable} openable${o.cancelled === true ? ", cancelled" : ""}`,
    );
    last = { scope, rows: ran.rows, stopped: o.cancelled === true };
    const { findings: _dropped, ...summary } = o;
    try {
      await deps.open(
        scanTitle(scope),
        renderScan({
          scope,
          outcome: summary,
          rows: ran.rows,
          now: deps.now(),
          safeUrl: deps.safeUrl,
        }),
      );
    } catch (e) {
      deps.log(`secret scan: opening the tab failed: ${oneLine(errText(e))}`);
    }
    const n = ran.rows.length;
    const scopeText = oneLine(scopeLabel(scope));
    if (n === 0) {
      void deps.info(
        o.cancelled === true
          ? `Secret scan of ${scopeText} was stopped before it finished: no likely secrets in the items it checked.`
          : `Secret scan of ${scopeText}: no likely secrets.`,
      );
      return;
    }
    const text = `Secret scan of ${scopeText}: ${plural(n, "likely secret", "likely secrets")}.`;
    const answer = await deps.info(text, GO_TO);
    if (answer === GO_TO) await goTo();
  }

  function buildFindingPickItems(rows: readonly LocatedFinding[]): PickItem<LocatedFinding>[] {
    const openable: PickItem<LocatedFinding>[] = [];
    const rest: PickItem<LocatedFinding>[] = [];
    for (const row of sortFindings(rows)) {
      const f = row.finding;
      const reason = reasonFor(row, deps.safeUrl);
      const item: PickItem<LocatedFinding> = {
        label: oneLine(f.title) || "(untitled)",
        description: `${whereText(row.location, f.service)} · ${oneLine(f.match_redacted)}`,
        value: row,
        ...(reason === undefined ? {} : { detail: reason }),
      };
      (reason === undefined ? openable : rest).push(item);
    }
    if (openable.length > 0 && rest.length > 0) {
      return [...openable, { label: "Cannot be opened here", kind: QUICK_PICK_SEPARATOR }, ...rest];
    }
    return [...openable, ...rest];
  }

  async function openFindingRow(row: LocatedFinding): Promise<void> {
    if (row.location.kind === "code") {
      // The scan-time check only ordered the list: resolve again, and open
      // exactly what resolves now — a repository added since then included.
      const resolved = await resolveFindingFile(row.location, deps.folders(), deps.realpath);
      if (resolved === undefined) {
        await deps.info(row.openable ? MOVED : NOT_IN_WINDOW);
        return;
      }
      await deps.openFileAt(resolved.target, resolved.line);
      return;
    }
    const reason = reasonFor(row, deps.safeUrl);
    if (reason !== undefined) {
      await deps.info(reason);
      return;
    }
    const url = row.finding.url === null ? undefined : deps.safeUrl(row.finding.url);
    if (url === undefined) {
      await deps.info("no link");
      return;
    }
    await deps.openExternal(url);
  }

  async function goTo(): Promise<void> {
    if (last === undefined) {
      await deps.info(NO_RECORD);
      return;
    }
    const record = last;
    // An empty Quick Pick reads as broken: say the last scan found nothing.
    if (record.rows.length === 0) {
      const scopeText = oneLine(scopeLabel(record.scope));
      await deps.info(
        record.stopped
          ? `The last scan of ${scopeText} was stopped before it finished: no likely secrets in the items it checked.`
          : `The last scan of ${scopeText} found no likely secrets.`,
      );
      return;
    }
    const items = buildFindingPickItems(record.rows);
    const picked = await deps.pick(items, {
      placeHolder: `Go to a secret finding — ${oneLine(scopeLabel(record.scope))}`,
    });
    const row = picked?.value;
    if (row === undefined) return;
    await openFindingRow(row);
  }

  return { scan, goTo };
}
