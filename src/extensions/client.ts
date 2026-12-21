import type {
  RegistryCallOptions,
  RegistryInfoParams,
  RegistryInfoResult,
  RegistryListResult,
  RegistrySearchParams,
  RegistrySearchResult,
} from "@nimbus-dev/client";
import { isJsonRpcError, jsonRpcErrorData } from "@nimbus-dev/client";
import { isMethodNotFound, rpcDataToken } from "../rpc-errors.js";

// The three extension-registry reads, and nothing else: adding, refreshing or
// removing a registry and installing stay at the terminal. `registry.list` reads
// the Gateway's database; `search` and `info` make the **Gateway** fetch the
// registries' signed indexes, which it records in its egress ledger. None
// reaches a model, so nothing here passes the pre-flight gate. No `vscode`.

export interface ExtensionsClientLike {
  registryList(): Promise<RegistryListResult>;
  registrySearch(
    params: RegistrySearchParams,
    opts?: RegistryCallOptions,
  ): Promise<RegistrySearchResult>;
  registryInfo(params: RegistryInfoParams, opts?: RegistryCallOptions): Promise<RegistryInfoResult>;
}

/** One latch key for the namespace. */
export const EXTENSIONS_METHOD = "registry.search";
export const EXTENSIONS_TIMEOUT_MS = 60_000;
export const EXTENSIONS_DEMO = "Extensions are not available on a demo Gateway.";
export const EXTENSIONS_UNSUPPORTED =
  "This Gateway cannot browse extensions — update the Nimbus Gateway.";

export type ExtensionsFailure = "demo" | "unsupported" | "timeout" | "registry" | "lan" | "other";

/** The `ERR_*` token: `data.code` first, then the message's. */
export function extensionsErrorToken(e: unknown): string | undefined {
  return rpcDataToken(e);
}

export function classifyExtensionsError(e: unknown): ExtensionsFailure {
  const data = jsonRpcErrorData(e);
  if (
    typeof data === "object" &&
    data !== null &&
    (data as { kind?: unknown }).kind === "demo_forbidden"
  ) {
    return "demo";
  }
  const token = extensionsErrorToken(e);
  if (token === "ERR_DEMO_FORBIDDEN") return "demo";
  if (isMethodNotFound(e)) return "unsupported";
  if (
    !isJsonRpcError(e) &&
    e instanceof Error &&
    e.message.startsWith("IPC request timed out after")
  ) {
    return "timeout";
  }
  if (token?.startsWith("ERR_REGISTRY_")) return "registry";
  if (isJsonRpcError(e) && /\bLAN\b/.test(e.message)) return "lan";
  return "other";
}
