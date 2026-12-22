import type { ServiceView } from "@nimbus-dev/client";
import { NOT_CONNECTED, RETRY, readyClient } from "../command-read.js";
import type { CommandUi } from "../command-ui.js";
import { oneLine, plainLine } from "../markdown-text.js";
import type { UnsupportedLatch } from "../rpc-errors.js";
import { pickServiceName } from "../service-pick.js";
import type { CostGetOptions, CostRead } from "./cache.js";
import { COST_WHY_METHOD, type CostPeriod, validateCostTarget } from "./client.js";

export { validateCostTarget };

import { costTitle, emptyCostMessage, renderCost } from "./render.js";

// *Show Cost of a Service…*: from a panel row (its service, 14 days, through
// the panel's cache) or the palette (a service, then a period, read fresh and
// never cached as unknown, so a typo cannot evict a panel key). Pure: the
// `vscode`-shaped UI is injected.

export interface CostCommandDeps extends CommandUi {
  read(target: string, period: CostPeriod, opts?: CostGetOptions): Promise<CostRead>;
  /** The catalog's services for the pick, this repository's first; undefined without one. */
  services(): Promise<{ repo: readonly ServiceView[]; all: readonly ServiceView[] } | undefined>;
  latch: UnsupportedLatch;
  /** The connected client, or undefined; only whether there is one is read. */
  client(): unknown;
}

export const PERIODS: ReadonlyArray<{ label: string; period: CostPeriod }> = [
  { label: "Last 14 days", period: "14d" },
  { label: "This week", period: "week" },
  { label: "This month", period: "month" },
  { label: "Last 30 days", period: "30d" },
  { label: "Last 90 days", period: "90d" },
];

const CHOOSE_ANOTHER = "Choose Another…";
const SERVICE_PICK = "The cost of which service?";
const PERIOD_PICK = "Over which period?";
const NAME_PROMPT = "A service or product name, as the Gateway's cost lines and rules name it";
const PROGRESS = "Reading the cost from the index…";

/** `{ service }` from a panel row or another caller, trimmed, or undefined. */
export function costArg(arg: unknown): string | undefined {
  if (typeof arg !== "object" || arg === null || !Object.hasOwn(arg, "service")) return undefined;
  const v: unknown = (arg as { service?: unknown }).service;
  if (typeof v !== "string" || validateCostTarget(v) !== undefined) return undefined;
  return v.trim();
}

function pickService(deps: CostCommandDeps): Promise<string | undefined> {
  return pickServiceName(deps, {
    placeHolder: SERVICE_PICK,
    prompt: NAME_PROMPT,
    validate: validateCostTarget,
    maxLabel: 64,
    listable: (id) => validateCostTarget(id) === undefined,
  });
}

/** `fromPalette`: a panel row reads through the panel's cache; the palette always reads fresh. */
type Asked = { target: string; period: CostPeriod; fromPalette: boolean };

/** The row's service over 14 days, or a service and then a period, asked for. */
async function whatToShow(deps: CostCommandDeps, arg: unknown): Promise<Asked | undefined> {
  const given = costArg(arg);
  if (given !== undefined) return { target: given, period: "14d", fromPalette: false };
  if (readyClient(deps, COST_WHY_METHOD) === undefined) return undefined;
  const target = await pickService(deps);
  if (target === undefined) return undefined;
  const picked = await deps.pick(PERIODS, { placeHolder: PERIOD_PICK });
  return picked === undefined ? undefined : { target, period: picked.period, fromPalette: true };
}

function readOptions(fromPalette: boolean, retry: boolean): CostGetOptions | undefined {
  if (fromPalette) return { uncached: true, ignoreBackoff: true };
  return retry ? { ignoreBackoff: true } : undefined;
}

async function openCost(
  deps: CostCommandDeps,
  name: string,
  r: Extract<CostRead, { kind: "ok" }>,
): Promise<void> {
  if (r.result.empty) {
    void deps.info(emptyCostMessage(name, r.result));
    return;
  }
  await deps.open(
    costTitle(name),
    renderCost(r.result, (u) => deps.safeUrl(u)),
  );
}

/** The service to read instead, when the Gateway has no cost lines for `name`. */
async function anotherService(deps: CostCommandDeps, name: string): Promise<string | undefined> {
  const choice = await deps.warn(
    `Nimbus has no cost lines for ${plainLine(name, 64)}.`,
    CHOOSE_ANOTHER,
  );
  return choice === CHOOSE_ANOTHER ? pickService(deps) : undefined;
}

/** Says why the cost could not be read; true when the user asked to retry. */
async function unanswered(
  deps: CostCommandDeps,
  r: Extract<CostRead, { kind: "disconnected" | "unsupported" | "failed" }>,
): Promise<boolean> {
  switch (r.kind) {
    case "disconnected":
      void deps.info(NOT_CONNECTED);
      return false;
    case "unsupported":
      void deps.warn(r.message);
      return false;
    case "failed": {
      const choice = await deps.warn(
        `Nimbus: could not read the cost: ${oneLine(r.message)}`,
        RETRY,
      );
      return choice === RETRY;
    }
  }
}

async function showCostFor(deps: CostCommandDeps, arg: unknown): Promise<void> {
  const asked = await whatToShow(deps, arg);
  if (asked === undefined) return;
  const { period, fromPalette } = asked;
  let target = asked.target;
  let retry = false;
  for (;;) {
    const name = target;
    const opts = readOptions(fromPalette, retry);
    retry = false;
    const r = await deps.withProgress(PROGRESS, () => deps.read(name, period, opts));
    if (r.kind === "ok") {
      await openCost(deps, name, r);
      return;
    }
    if (r.kind === "unknown-target") {
      const next = await anotherService(deps, name);
      if (next === undefined) return;
      target = next;
      continue;
    }
    retry = await unanswered(deps, r);
    if (!retry) return;
  }
}

export function createCostCommands(deps: CostCommandDeps): {
  showCostFor(arg?: unknown): Promise<void>;
} {
  return { showCostFor: (arg?: unknown) => showCostFor(deps, arg) };
}
