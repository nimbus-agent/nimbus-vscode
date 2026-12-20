import type { MemoryListResult } from "@nimbus-dev/client";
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

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const PROGRESS = "Reading what Nimbus remembers…";
const FAILED = "Nimbus could not read its memory.";
const RETRY = "Retry";

export interface MemoryCommandDeps extends CommandUi {
  client(): MemoryClientLike | undefined;
  latch: UnsupportedLatch;
}

function tell(deps: CommandUi, message: string): void {
  if (message === MEMORY_UNAVAILABLE) void deps.info(message);
  else void deps.warn(message);
}

function refusal(e: unknown): string | undefined {
  if (isMethodNotFound(e)) return MEMORY_UNSUPPORTED;
  const token = rpcDataToken(e);
  if (token === MEMORY_UNAVAILABLE_TOKEN) return MEMORY_UNAVAILABLE;
  if (token === MEMORY_FORBIDDEN_TOKEN) return MEMORY_FORBIDDEN;
  return undefined;
}

export function createMemoryCommands(deps: MemoryCommandDeps): { show(): Promise<void> } {
  async function read(origin: MemoryClientLike): Promise<MemoryListResult | undefined> {
    for (;;) {
      try {
        return await deps.withProgress(PROGRESS, () => origin.memoryList({ limit: MEMORY_LIMIT }));
      } catch (e) {
        const replaced = deps.client() !== origin;
        const refused = refusal(e);
        deps.log.warn(
          `memory.list failed (${rpcDataToken(e) ?? (isMethodNotFound(e) ? "-32601" : "no token")}${replaced ? ", connection replaced" : ""})`,
        );
        if (replaced) return undefined;
        if (refused !== undefined) {
          deps.latch.set(MEMORY_METHOD, refused);
          tell(deps, refused);
          return undefined;
        }
        if ((await deps.error(FAILED, RETRY)) !== RETRY) return undefined;
        if (deps.client() !== origin) return undefined;
      }
    }
  }

  return {
    async show(): Promise<void> {
      const latched = deps.latch.get(MEMORY_METHOD);
      if (latched !== undefined) {
        tell(deps, latched);
        return;
      }
      const origin = deps.client();
      if (origin === undefined) {
        void deps.info(NOT_CONNECTED);
        return;
      }
      const result = await read(origin);
      if (result === undefined) return;
      await deps.open(MEMORY_TITLE, renderMemory(result, deps.now()));
    },
  };
}
