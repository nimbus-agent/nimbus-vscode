import type { MemoryListParams, MemoryListResult } from "@nimbus-dev/client";

// The episodic-memory read, and nothing else: forgetting stays at the terminal.
// It reads the Gateway's local database and reaches no model, so nothing here
// passes the pre-flight gate. No `vscode`.

export interface MemoryClientLike {
  memoryList(p?: MemoryListParams): Promise<MemoryListResult>;
}

export const MEMORY_METHOD = "memory.list";
export const MEMORY_LIMIT = 500;
export const MEMORY_TITLE = "Nimbus memory.md";
export const MEMORY_UNSUPPORTED =
  "This Gateway has no episodic memory — update the Nimbus Gateway.";
export const MEMORY_UNAVAILABLE =
  "This Gateway keeps no episodic memory (a demo Gateway never does).";
export const MEMORY_FORBIDDEN = "The Gateway refused to show its memory to this editor.";
export const MEMORY_UNAVAILABLE_TOKEN = "ERR_MEMORY_UNAVAILABLE";
export const MEMORY_FORBIDDEN_TOKEN = "ERR_MEMORY_FORBIDDEN_CLIENT";
