import type { ServiceView } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { noCodicons, oneLine, plainLine } from "../markdown-text.js";
import type { UnsupportedLatch } from "../rpc-errors.js";
import type { CostGetOptions, CostRead } from "./cache.js";
import { COST_WHY_METHOD, type CostPeriod } from "./client.js";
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

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const RETRY = "Retry";
const CHOOSE_ANOTHER = "Choose Another…";
const TYPE_A_NAME = "Type a name…";
const SERVICE_PICK = "The cost of which service?";
const PERIOD_PICK = "Over which period?";
const NAME_PROMPT = "A service or product name, as the Gateway's cost lines and rules name it";
const PROGRESS = "Reading the cost from the index…";

/** Why `v` cannot be sent as a cost target, or undefined when it can. */
export function validateCostTarget(v: string): string | undefined {
  const t = v.trim();
  if (t === "") return "Enter a service or product name.";
  if (t.length > 64) return "At most 64 characters.";
  if (/[\p{Cc}\p{Cf}]/u.test(t)) return "One line of plain text.";
  return undefined;
}

/** `{ service }` from a panel row or another caller, trimmed, or undefined. */
export function costArg(arg: unknown): string | undefined {
  if (typeof arg !== "object" || arg === null || !Object.hasOwn(arg, "service")) return undefined;
  const v: unknown = (arg as { service?: unknown }).service;
  if (typeof v !== "string" || validateCostTarget(v) !== undefined) return undefined;
  return v.trim();
}

export function createCostCommands(deps: CostCommandDeps): {
  showCostFor(arg?: unknown): Promise<void>;
} {
  async function pickService(): Promise<string | undefined> {
    const catalog = await deps.services();
    const seen = new Set<string>();
    const items: Array<{ label: string; service?: string }> = [];
    for (const s of [...(catalog?.repo ?? []), ...(catalog?.all ?? [])]) {
      if (seen.has(s.id) || validateCostTarget(s.id) !== undefined) continue;
      seen.add(s.id);
      items.push({ label: noCodicons(plainLine(s.id, 64)), service: s.id });
    }
    items.push({ label: TYPE_A_NAME });
    const picked = await deps.pick(items, { placeHolder: SERVICE_PICK });
    if (picked === undefined) return undefined;
    if (picked.service !== undefined) return picked.service;
    const typed = await deps.input({
      prompt: NAME_PROMPT,
      value: "",
      validateInput: validateCostTarget,
    });
    return typed?.trim();
  }

  async function pickPeriod(): Promise<CostPeriod | undefined> {
    const picked = await deps.pick(PERIODS, { placeHolder: PERIOD_PICK });
    return picked?.period;
  }

  async function showCostFor(arg?: unknown): Promise<void> {
    let target = costArg(arg);
    let period: CostPeriod = "14d";
    // A panel row reads through the panel's cache; the palette always reads fresh.
    const fromPalette = target === undefined;
    if (target === undefined) {
      const latched = deps.latch.get(COST_WHY_METHOD);
      if (latched !== undefined) {
        void deps.warn(latched);
        return;
      }
      if (deps.client() === undefined) {
        void deps.info(NOT_CONNECTED);
        return;
      }
      target = await pickService();
      if (target === undefined) return;
      const p = await pickPeriod();
      if (p === undefined) return;
      period = p;
    }
    let retry = false;
    for (;;) {
      const name = target;
      let opts: CostGetOptions | undefined;
      if (fromPalette) opts = { uncached: true, ignoreBackoff: true };
      else if (retry) opts = { ignoreBackoff: true };
      retry = false;
      const r = await deps.withProgress(PROGRESS, () => deps.read(name, period, opts));
      switch (r.kind) {
        case "ok":
          if (r.result.empty) {
            void deps.info(emptyCostMessage(name, r.result));
            return;
          }
          await deps.open(
            costTitle(name),
            renderCost(r.result, (u) => deps.safeUrl(u)),
          );
          return;
        case "unknown-target": {
          const choice = await deps.warn(
            `Nimbus has no cost lines for ${plainLine(name, 64)}.`,
            CHOOSE_ANOTHER,
          );
          if (choice !== CHOOSE_ANOTHER) return;
          const next = await pickService();
          if (next === undefined) return;
          target = next;
          continue;
        }
        case "disconnected":
          void deps.info(NOT_CONNECTED);
          return;
        case "unsupported":
          void deps.warn(r.message);
          return;
        case "failed": {
          const choice = await deps.warn(
            `Nimbus: could not read the cost: ${oneLine(r.message)}`,
            RETRY,
          );
          if (choice !== RETRY) return;
          retry = true;
        }
      }
    }
  }

  return { showCostFor };
}
