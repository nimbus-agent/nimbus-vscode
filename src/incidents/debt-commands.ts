import type {
  IncidentDebtOptions,
  IncidentDebtParams,
  IncidentDebtResult,
} from "@nimbus-dev/client";
import { RETRY, readyClient, tellRefusal } from "../command-read.js";
import type { CommandUi } from "../command-ui.js";
import { isMethodNotFound, rpcDataToken, type UnsupportedLatch } from "../rpc-errors.js";
import { DEBT_METHOD, DEBT_TITLE, DEBT_WINDOWS, renderDebt } from "./debt.js";

// *Show Incident Debt…*, over injected deps: a window, one read, one tab. Its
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

export interface DebtCommandDeps extends CommandUi {
  client(): DebtClientLike | undefined;
  latch: UnsupportedLatch;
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

export function createDebtCommand(deps: DebtCommandDeps): { show(): Promise<void> } {
  const ready = (): DebtClientLike | undefined => readyClient(deps, DEBT_METHOD, DEBT_UNAVAILABLE);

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
        await deps.open(DEBT_TITLE, renderDebt(r, deps.now()));
        return;
      } catch (e) {
        if (!(await failed(deps, c, e))) return;
      }
    }
  }

  return { show };
}
