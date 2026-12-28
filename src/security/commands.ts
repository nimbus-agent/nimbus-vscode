// Nimbus: Scan the Index for Secrets…  and  Nimbus: Go to Secret Finding…
// Over injected deps: the real modal, progress and openers come from
// activation/index-checks.ts. No model is reached and nothing leaves the machine, so this
// sits outside the pre-flight gate; the Gateway writes its own audit row.
//
// `context_snippet` is dropped the moment the outcome arrives (dropSnippets),
// and the log gets counts only — never a title, a match or a snippet.

import { errMsg } from "../logging.js";
import { oneLine } from "../markdown-text.js";
import type { PickItem, SecretScanClientLike, SecretScanDeps } from "./commands/deps.js";
import { goToFinding, QUICK_PICK_SEPARATOR, type ScanRecord } from "./commands/go-to.js";
import { type Ran, reportScanFailure, run, SCAN_LATCH_METHOD } from "./commands/run.js";
import { renderScan, scanTitle } from "./findings.js";
import {
  folderScope,
  nothingIndexed,
  type ScanScope,
  scannedScope,
  scopeLabel,
  sourceScopes,
} from "./scope.js";

export type { PickItem, SecretScanClientLike, SecretScanDeps } from "./commands/deps.js";
export { QUICK_PICK_SEPARATOR } from "./commands/go-to.js";
export { doneAlreadySettled, SCAN_LATCH_METHOD, SCAN_TIMEOUT_MS } from "./commands/run.js";

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const ALREADY_RUNNING = "A scan is already running.";
const GO_TO = "Go to a Finding…";

const MODAL_TITLE = "Scan the Nimbus index for secrets?";
const MODAL_DETAIL =
  "This reads what Nimbus has indexed — synced copies, not your working tree. Until it finishes, the Nimbus Gateway answers nothing else: this window's panels, other editors, the CLI and syncs all wait, and the scan cannot be stopped once started. Scanning code only is the fastest.";
const BACKGROUND_DETAIL =
  "This reads what Nimbus has indexed — synced copies, not your working tree. Nimbus keeps answering while it runs, and you can cancel it.";
const GATEWAY_CHANGED =
  "Nimbus reconnected to an older Gateway, so nothing was scanned. Run the command again.";
const THIS_FOLDER = "Scan This Folder";
const CODE_ONLY = "Scan Code Only";
const CHOOSE = "Choose a Source…";
const EVERYTHING = "Scan Everything";

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The last scan this window finished, for Go to a Finding. */
type ScanState = { last: ScanRecord | undefined };

/** The window's folder, or the one picked when it has several. */
async function chooseFolder(
  deps: SecretScanDeps,
  folders: readonly string[],
): Promise<ScanScope | undefined> {
  const [only, ...others] = folders;
  if (only !== undefined && others.length === 0) return folderScope(only);
  const items = folders.map((root): PickItem<ScanScope> => {
    const value = folderScope(root);
    return { label: value.kind === "folder" ? value.name : root, description: root, value };
  });
  const picked = await deps.pick(items, { placeHolder: "Choose a folder to scan for secrets" });
  return picked?.value;
}

async function chooseScope(
  deps: SecretScanDeps,
  client: SecretScanClientLike,
  background: boolean,
): Promise<ScanScope | undefined> {
  const folders = background ? deps.folders() : [];
  const answer = await deps.modal(
    MODAL_TITLE,
    background ? BACKGROUND_DETAIL : MODAL_DETAIL,
    ...(folders.length > 0 ? [THIS_FOLDER] : []),
    CODE_ONLY,
    CHOOSE,
    EVERYTHING,
  );
  if (answer === THIS_FOLDER) return chooseFolder(deps, folders);
  if (answer === CODE_ONLY) return { kind: "code" };
  if (answer === EVERYTHING) return { kind: "all" };
  if (answer !== CHOOSE) return undefined;
  let sources: ScanScope[] = [];
  try {
    sources = sourceScopes(await client.connectorListStatus());
  } catch (e) {
    deps.log(`secret scan: connectorListStatus failed: ${oneLine(errMsg(e))}`);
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
  found: { rows: number; stopped: boolean; nothing: string | undefined },
): Promise<void> {
  if (found.nothing !== undefined) {
    void deps.info(oneLine(found.nothing));
    return;
  }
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
    deps.log(`secret scan: opening the tab failed: ${oneLine(errMsg(e))}`);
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
  const background = await deps.scansInBackground(before);
  const asked = await chooseScope(deps, before, background);
  if (asked === undefined) return;
  // The modal may have stood open across a reconnect.
  const client = deps.client();
  if (client === undefined) {
    await deps.error(NOT_CONNECTED);
    return;
  }
  // …and to an older Gateway, which would scan everything and pause meanwhile:
  // not what the dialog just said.
  if (background && !(await deps.scansInBackground(client))) {
    await deps.error(GATEWAY_CHANGED);
    return;
  }
  let ran: Ran;
  try {
    ran = await run(deps, client, asked, background);
  } catch (e) {
    await reportScanFailure(deps, e);
    return;
  }
  logCounts(deps, ran);
  const stopped = ran.outcome.cancelled === true;
  const scope = scannedScope(asked, ran.outcome);
  state.last = { scope, rows: ran.rows, stopped, itemsScanned: ran.outcome.items_scanned };
  await openReport(deps, scope, ran);
  await announce(deps, state, scope, {
    rows: ran.rows.length,
    stopped,
    nothing: nothingIndexed(scope, ran.outcome),
  });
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
