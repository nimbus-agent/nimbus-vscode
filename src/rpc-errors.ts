import { jsonRpcErrorCode } from "@nimbus-dev/client";

// Pure helpers for reading a Gateway JSON-RPC failure. No `vscode`.

/** The `ERR_*` token a Gateway error carries: its string `code`, else the message's leading token. */
export function rpcErrorToken(e: unknown): string | undefined {
  if (typeof e === "object" && e !== null) {
    const code: unknown = (e as { code?: unknown }).code;
    if (typeof code === "string" && code.startsWith("ERR_")) return code;
  }
  let message = "";
  if (e instanceof Error) message = e.message;
  else if (typeof e === "object" && e !== null) {
    const m: unknown = (e as { message?: unknown }).message;
    if (typeof m === "string") message = m;
  }
  return /^(ERR_[A-Z0-9_]+)/.exec(message)?.[1];
}

/** The `ERR_*` token in the error's `data.code` first, then where `rpcErrorToken` looks. */
export function rpcDataToken(e: unknown): string | undefined {
  if (typeof e === "object" && e !== null) {
    const data: unknown = (e as { data?: unknown }).data;
    if (typeof data === "object" && data !== null) {
      const code: unknown = (data as { code?: unknown }).code;
      if (typeof code === "string" && code.startsWith("ERR_")) return code;
    }
  }
  return rpcErrorToken(e);
}

/** JSON-RPC "method not found": a Gateway that predates the method. */
export function isMethodNotFound(e: unknown): boolean {
  return jsonRpcErrorCode(e) === -32601;
}

/** Remembers, per method, the user-facing message for a method the Gateway lacks. */
export interface UnsupportedLatch {
  get(method: string): string | undefined;
  set(method: string, message: string): void;
  /** Forgets one method. */
  delete(method: string): void;
  /** Forgets all; called on reconnect. */
  clear(): void;
}

export function createUnsupportedLatch(): UnsupportedLatch {
  const map = new Map<string, string>();
  return {
    get: (m) => map.get(m),
    set: (m, message) => {
      map.set(m, message);
    },
    delete: (m) => {
      map.delete(m);
    },
    clear: () => map.clear(),
  };
}
