import type { MemoryListResult } from "@nimbus-dev/client";
import { latchedReadFailed, readWithRetry, readyClient } from "../command-read.js";
import type { CommandUi } from "../command-ui.js";
import { isMethodNotFound, rpcDataToken, type UnsupportedLatch } from "../rpc-errors.js";
import {
  MEMORY_FORBIDDEN,
  MEMORY_FORBIDDEN_TOKEN,
  MEMORY_LIMIT,
  MEMORY_METHOD,
  MEMORY_TITLE,
  MEMORY_UNAVAILABLE,
  MEMORY_UNAVAILABLE_TOKEN,
  MEMORY_UNSUPPORTED,
  type MemoryClientLike,
} from "./client.js";
import { renderMemory } from "./render.js";

// *Show What Nimbus Remembers*, over injected deps: one read into a tab. A
// refusal that will not change without a restart or a reconnect is latched. The
// log carries a code or token only, never an error's message or a summary.
// No `vscode`.

const PROGRESS = "Reading what Nimbus remembers…";
const FAILED = "Nimbus could not read its memory.";

export interface MemoryCommandDeps extends CommandUi {
  client(): MemoryClientLike | undefined;
  latch: UnsupportedLatch;
}

function refusal(e: unknown): string | undefined {
  if (isMethodNotFound(e)) return MEMORY_UNSUPPORTED;
  const token = rpcDataToken(e);
  if (token === MEMORY_UNAVAILABLE_TOKEN) return MEMORY_UNAVAILABLE;
  if (token === MEMORY_FORBIDDEN_TOKEN) return MEMORY_FORBIDDEN;
  return undefined;
}

export function createMemoryCommands(deps: MemoryCommandDeps): { show(): Promise<void> } {
  return {
    async show(): Promise<void> {
      const origin = readyClient(deps, MEMORY_METHOD, MEMORY_UNAVAILABLE);
      if (origin === undefined) return;
      const result: MemoryListResult | undefined = await readWithRetry(
        deps,
        PROGRESS,
        () => origin.memoryList({ limit: MEMORY_LIMIT }),
        (e) =>
          latchedReadFailed(deps, e, {
            method: "memory.list",
            latchKey: MEMORY_METHOD,
            origin,
            refusal,
            quiet: MEMORY_UNAVAILABLE,
            failed: FAILED,
          }),
      );
      if (result === undefined) return;
      await deps.open(MEMORY_TITLE, renderMemory(result, deps.now()));
    },
  };
}
