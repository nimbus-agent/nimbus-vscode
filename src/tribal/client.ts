import type { TribalListParams, TribalListResult } from "@nimbus-dev/client";

// The tribal-knowledge read, and nothing else: starting, stopping, scanning,
// dismissing and capturing stay at the terminal. It reads the Gateway's local
// database and reaches no model, so nothing here passes the pre-flight gate.
// No `vscode`.

export interface TribalClientLike {
  tribalList(p?: TribalListParams): Promise<TribalListResult>;
}

export const TRIBAL_METHOD = "tribal.list";
export const TRIBAL_OFF =
  "Tribal knowledge is off on this Gateway — it is turned on with `[tribal] enabled = true` in the Gateway's nimbus.toml, or the Gateway predates it.";
