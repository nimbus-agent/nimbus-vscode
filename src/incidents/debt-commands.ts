import type {
  IncidentDebtOptions,
  IncidentDebtParams,
  IncidentDebtResult,
} from "@nimbus-dev/client";
import { RETRY, readyClient, tellRefusal } from "../command-read.js";
import type { CommandUi } from "../command-ui.js";
import { isMethodNotFound, rpcDataToken, type UnsupportedLatch } from "../rpc-errors.js";
import { DEBT_METHOD, DEBT_TITLE, DEBT_WINDOWS, renderDebt } from "./debt.js";
import { type DebtFileDeps, debtPicks, resolveDebtFile } from "./debt-file.js";

// *Show Incident Debt…*, over injected deps: a window, one read, one tab, then
// an offer to go to a listed symbol whose file is in this window. Its
// refusals are classified here and latch only the debt read, never the
// incident reads beside it. The Gateway's message is neither shown nor logged
// (it may carry a path on its machine); only its token. No `vscode`.

export interface DebtClientLike {
  incidentDebt(p?: IncidentDebtParams, opts?: IncidentDebtOptions): Promise<IncidentDebtResult>;
}

/** Each git-aware root can cost three 30 s `git` calls on the Gateway. */
export const DEBT_TIMEOUT_MS = 120_000;

export const DEBT_UNAVAILABLE = "This Gateway cannot work out incident debt.";
export const DEBT_FORBIDDEN =
  "This Gateway does not serve incident debt to the editor — update the Nimbus Gateway.";
export const DEBT_UNSUPPORTED = "This Gateway has no incident debt — update the Nimbus Gateway.";

const CONNECTION_CHANGED =
  "The Gateway connection changed while incident debt was being worked out. Try again.";
const PLACEHOLDER =
  "Which incidents? The Gateway reads git history on its machine; this can take a minute.";
const PROGRESS = "Working out incident debt…";
const FAILED = "Nimbus could not work out incident debt.";

export const GO_TO_SYMBOL = "Go to Symbol…";
export const DEBT_NO_RESULT = "Run Show Incident Debt first.";
export const DEBT_EMPTY = "The last incident debt result lists no code.";
export const DEBT_NONE_HERE =
  "None of the files in the last incident debt result can be opened in this window.";
export const DEBT_MOVED = "That file can no longer be opened in this window, so it was not opened.";
const OPEN_FAILED = "That file could not be opened.";

export interface DebtCommandDeps extends CommandUi, DebtFileDeps {
  client(): DebtClientLike | undefined;
  latch: UnsupportedLatch;
  /** Opens a file at the symbol's declaration. */
  openSymbol(path: string, symbol: string): Promise<void>;
}

/** A refusal to latch and tell; undefined for an ordinary failure. */
function refusal(e: unknown): string | undefined {
  if (isMethodNotFound(e)) return DEBT_UNSUPPORTED;
  const token = rpcDataToken(e);
  if (token === "ERR_DEBT_UNAVAILABLE") return DEBT_UNAVAILABLE;
  if (token === "ERR_INCIDENT_FORBIDDEN_CLIENT") return DEBT_FORBIDDEN;
  return undefined;
}

/** Says what a failed read through `c` means; true when the user asked to retry. */
async function failed(deps: DebtCommandDeps, c: DebtClientLike, e: unknown): Promise<boolean> {
  if (deps.client() !== c) {
    void deps.warn(CONNECTION_CHANGED);
    return false;
  }
  const message = refusal(e);
  if (message !== undefined) {
    deps.latch.set(DEBT_METHOD, message);
    deps.log.info(`${DEBT_METHOD}: refused (${rpcDataToken(e) ?? "no such method"})`);
    tellRefusal(deps, message, DEBT_UNAVAILABLE);
    return false;
  }
  deps.log.warn(`${DEBT_METHOD}: failed (${rpcDataToken(e) ?? "no token"})`);
  return (await deps.error(FAILED, RETRY)) === RETRY;
}

/** *Go to Incident Debt Symbol…*: the last result's openable files, checked again at the click. */
async function goToSymbol(
  deps: DebtCommandDeps,
  last: IncidentDebtResult | undefined,
): Promise<void> {
  if (last === undefined || last.symbols.length === 0) {
    void deps.info(last === undefined ? DEBT_NO_RESULT : DEBT_EMPTY);
    return;
  }
  const rows = await debtPicks(last.symbols, deps);
  if (rows.length === 0) {
    void deps.info(DEBT_NONE_HERE);
    return;
  }
  const total = last.symbols.length;
  const picked = await deps.pick(rows, {
    placeHolder:
      rows.length === total
        ? "Go to code tied to several incidents"
        : `Go to code tied to several incidents — ${rows.length} of ${total} can be opened in this window`,
  });
  if (picked === undefined) return;
  const file = await resolveDebtFile(picked.symbol, deps);
  if (file === undefined) {
    void deps.info(DEBT_MOVED);
    return;
  }
  try {
    await deps.openSymbol(file.target, picked.symbol.name);
  } catch {
    // The error names the path, which is neither logged nor shown.
    deps.log.warn("incident debt: a file could not be opened");
    void deps.error(OPEN_FAILED);
  }
}

export function createDebtCommand(deps: DebtCommandDeps): {
  show(): Promise<void>;
  goTo(): Promise<void>;
} {
  let last: IncidentDebtResult | undefined;
  const ready = (): DebtClientLike | undefined => readyClient(deps, DEBT_METHOD, DEBT_UNAVAILABLE);

  /** After the tab: offered only when there is a file to go to. */
  async function offer(r: IncidentDebtResult): Promise<void> {
    const n = (await debtPicks(r.symbols, deps)).length;
    if (n === 0) return;
    const text = `Incident debt: ${n} of ${r.symbols.length} listed can be opened in this window.`;
    if ((await deps.info(text, GO_TO_SYMBOL)) === GO_TO_SYMBOL) await goToSymbol(deps, r);
  }

  async function show(): Promise<void> {
    if (ready() === undefined) return;
    const picked = await deps.pick(
      DEBT_WINDOWS.map((w) => ({ label: w.label, detail: w.detail, params: w.params })),
      { placeHolder: PLACEHOLDER },
    );
    if (picked === undefined) return;
    for (;;) {
      const c = ready();
      if (c === undefined) return;
      try {
        const r = await deps.withProgress(PROGRESS, () =>
          c.incidentDebt(picked.params, { timeoutMs: DEBT_TIMEOUT_MS }),
        );
        last = r;
        await deps.open(DEBT_TITLE, renderDebt(r, deps.now()));
        // Not awaited: the message waits for a click. The error may name a path.
        offer(r).catch(() => deps.log.warn("incident debt: the offer to open a file failed"));
        return;
      } catch (e) {
        if (!(await failed(deps, c, e))) return;
      }
    }
  }

  return { show, goTo: () => goToSymbol(deps, last) };
}
