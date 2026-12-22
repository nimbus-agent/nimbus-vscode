import type { MemoryListResult } from "@nimbus-dev/client";
import { failureTag, RETRY, readWithRetry, readyClient, tellRefusal } from "../command-read.js";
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

/** Says what a failed read means; true when the user asked to retry on the same connection. */
async function failed(
  deps: MemoryCommandDeps,
  origin: MemoryClientLike,
  e: unknown,
): Promise<boolean> {
  const replaced = deps.client() !== origin;
  const refused = refusal(e);
  deps.log.warn(`memory.list failed (${failureTag(e)}${replaced ? ", connection replaced" : ""})`);
  if (replaced) return false;
  if (refused !== undefined) {
    deps.latch.set(MEMORY_METHOD, refused);
    tellRefusal(deps, refused, MEMORY_UNAVAILABLE);
    return false;
  }
  return (await deps.error(FAILED, RETRY)) === RETRY && deps.client() === origin;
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
        (e) => failed(deps, origin, e),
      );
      if (result === undefined) return;
      await deps.open(MEMORY_TITLE, renderMemory(result, deps.now()));
    },
  };
}
