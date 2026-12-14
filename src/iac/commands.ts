// The *Show IaC Drift* command: reads the Gateway's latest drift findings
// fresh and opens them in a read-only tab. Over injected deps; no `vscode`.
// Reaches no model, so it sits outside the pre-flight gate.

import { oneLine } from "../markdown-text.js";
import type { IacDriftCache } from "./drift-cache.js";
import { renderIacDrift } from "./render.js";

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const RETRY = "Retry";

export interface ShowIacDriftDeps {
  cache: IacDriftCache;
  open(title: string, content: string): Promise<void>;
  error(msg: string, ...items: string[]): Thenable<string | undefined>;
  /** Refreshes the context panel, whose row may now be stale or fresh. */
  recollect(): void;
  now(): number;
}

export async function showIacDrift(deps: ShowIacDriftDeps): Promise<void> {
  const read = await deps.cache.get({ fresh: true });
  switch (read.kind) {
    case "disconnected":
      void deps.error(NOT_CONNECTED);
      return;
    case "failed": {
      const choice = await deps.error(oneLine(read.message), RETRY);
      if (choice === RETRY) await showIacDrift(deps);
      return;
    }
    case "ok":
    case "unsupported":
      await deps.open("IaC drift.md", renderIacDrift(read, deps.now()));
      deps.recollect();
      return;
  }
}
