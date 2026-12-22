import type { CostWhyParams, CostWhyResult } from "@nimbus-dev/client";
import { rpcDataToken } from "../rpc-errors.js";

// The cost seam: `cost.why` and nothing else. Writing a cost report and
// sending it to a channel stay at the terminal. A local-index read that
// reaches no model and writes nothing, so it sits outside the pre-flight gate.
// Pure, no `vscode`.

export interface CostClientLike {
  costWhy(params: CostWhyParams): Promise<CostWhyResult>;
}

export type CostPeriod = NonNullable<CostWhyParams["period"]>;

export const COST_WHY_METHOD = "cost.why";
export const COST_UNSUPPORTED =
  "This Gateway cannot explain costs (it has no cost.why) — update the Nimbus Gateway.";
export const COST_FORBIDDEN = "The Gateway refuses cost reads from the editor.";
export const COST_FORBIDDEN_TOKEN = "ERR_COST_FORBIDDEN_CLIENT";

/** A Gateway error's `ERR_*` token: the error's `data.code` first. */
export const costErrorToken: (e: unknown) => string | undefined = rpcDataToken;

/** Why `v` cannot be sent as a cost target, or undefined when it can. */
export function validateCostTarget(v: string): string | undefined {
  const t = v.trim();
  if (t === "") return "Enter a service or product name.";
  if (t.length > 64) return "At most 64 characters.";
  if (/[\p{Cc}\p{Cf}]/u.test(t)) return "One line of plain text.";
  return undefined;
}
