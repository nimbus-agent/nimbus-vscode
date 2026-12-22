// Nimbus: Scan the Index for Secrets…  and  Nimbus: Go to Secret Finding…
// Over injected deps: the real modal, progress and openers come from
// activation/index-checks.ts. No model is reached and nothing leaves the machine, so this
// sits outside the pre-flight gate; the Gateway writes its own audit row.
//
// `context_snippet` is dropped the moment the outcome arrives (dropSnippets),
// and the log gets counts only — never a title, a match or a snippet.

import { oneLine } from "../markdown-text.js";
import type { PickItem, SecretScanClientLike, SecretScanDeps } from "./commands/deps.js";
import { goToFinding, QUICK_PICK_SEPARATOR, type ScanRecord } from "./commands/go-to.js";
import { errText, type Ran, reportScanFailure, run, SCAN_LATCH_METHOD } from "./commands/run.js";
import { renderScan, scanTitle } from "./findings.js";
import { type ScanScope, scopeLabel, sourceScopes } from "./scope.js";

export type { PickItem, SecretScanClientLike, SecretScanDeps } from "./commands/deps.js";
export { QUICK_PICK_SEPARATOR } from "./commands/go-to.js";
export { doneAlreadySettled, SCAN_LATCH_METHOD, SCAN_TIMEOUT_MS } from "./commands/run.js";

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const ALREADY_RUNNING = "A scan is already running.";
const GO_TO = "Go to a Finding…";

const MODAL_TITLE = "Scan the Nimbus index for secrets?";
const MODAL_DETAIL =
  "This reads what Nimbus has indexed — synced copies, not your working tree. Until it finishes, the Nimbus Gateway answers nothing else: this window's panels, other editors, the CLI and syncs all wait, and the scan cannot be stopped once started. Scanning code only is the fastest.";
const CODE_ONLY = "Scan Code Only";
const CHOOSE = "Choose a Source…";
const EVERYTHING = "Scan Everything";

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The last scan this window finished, for Go to a Finding. */
type ScanState = { last: ScanRecord | undefined };

async function chooseScope(
  deps: SecretScanDeps,
  client: SecretScanClientLike,
): Promise<ScanScope | undefined> {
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

/** What the scan found, as one message offering the pick when there is something to pick. */
async function announce(
  deps: SecretScanDeps,
  state: ScanState,
  scope: ScanScope,
  found: { rows: number; stopped: boolean },
): Promise<void> {
  const scopeText = oneLine(scopeLabel(scope));
  if (found.rows === 0) {
    void deps.info(
      found.stopped
        ? `Secret scan of ${scopeText} was stopped before it finished: no likely secrets in the items it checked.`
        : `Secret scan of ${scopeText}: no likely secrets.`,
    );
    return;
  }
  const text = `Secret scan of ${scopeText}: ${plural(found.rows, "likely secret", "likely secrets")}.`;
  const answer = await deps.info(text, GO_TO);
  if (answer === GO_TO) await goToFinding(deps, state.last);
}

/** Opens the tab. A failure here is logged: the scan itself succeeded. */
async function openReport(deps: SecretScanDeps, scope: ScanScope, ran: Ran): Promise<void> {
  const { findings: _dropped, ...summary } = ran.outcome;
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
}

function logCounts(deps: SecretScanDeps, ran: Ran): void {
  const o = ran.outcome;
  const codeRows = ran.rows.filter((r) => r.location.kind === "code").length;
  const openable = ran.rows.filter((r) => r.openable).length;
  const cancelled = o.cancelled === true ? ", cancelled" : "";
  deps.log(
    `secret scan: ${o.items_scanned} items, ${o.findings_count} findings, ${o.muted_count} muted, ${codeRows} located, ${openable} openable${cancelled}`,
  );
}

async function scanLocked(deps: SecretScanDeps, state: ScanState): Promise<void> {
  const before = deps.client();
  if (before === undefined) return;
  const scope = await chooseScope(deps, before);
  if (scope === undefined) return;
  // The modal may have stood open across a reconnect.
  const client = deps.client();
  if (client === undefined) {
    await deps.error(NOT_CONNECTED);
    return;
  }
  let ran: Ran;
  try {
    ran = await run(deps, client, scope);
  } catch (e) {
    await reportScanFailure(deps, e);
    return;
  }
  logCounts(deps, ran);
  const stopped = ran.outcome.cancelled === true;
  state.last = { scope, rows: ran.rows, stopped };
  await openReport(deps, scope, ran);
  await announce(deps, state, scope, { rows: ran.rows.length, stopped });
}

export function createSecretScan(deps: SecretScanDeps): {
  scan(): Promise<void>;
  goTo(): Promise<void>;
} {
  let running = false;
  const state: ScanState = { last: undefined };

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
      await scanLocked(deps, state);
    } finally {
      running = false;
    }
  }

  return { scan, goTo: () => goToFinding(deps, state.last) };
}
