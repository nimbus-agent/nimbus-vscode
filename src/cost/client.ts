import type { CostWhyParams, CostWhyResult } from "@nimbus-dev/client";
import { jsonRpcErrorData } from "@nimbus-dev/client";
import { rpcErrorToken } from "../rpc-errors.js";

// The cost seam: `cost.why` and nothing else. The report and its delivery
// channels (`cost.report.*`) stay at the terminal. A local-index read that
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

/** A Gateway error's `ERR_*` token: the error's `data.code` first, then `rpcErrorToken`. */
export function costErrorToken(e: unknown): string | undefined {
  const data = jsonRpcErrorData(e);
  if (typeof data === "object" && data !== null) {
    const code: unknown = (data as { code?: unknown }).code;
    if (typeof code === "string" && code.startsWith("ERR_")) return code;
  }
  return rpcErrorToken(e);
}

/** Why `v` cannot be sent as a cost target, or undefined when it can. */
export function validateCostTarget(v: string): string | undefined {
  const t = v.trim();
  if (t === "") return "Enter a service or product name.";
  if (t.length > 64) return "At most 64 characters.";
  if (/[\p{Cc}\p{Cf}]/u.test(t)) return "One line of plain text.";
  return undefined;
}
