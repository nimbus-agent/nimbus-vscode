import type { CommandUi } from "./command-ui.js";
import { isMethodNotFound, rpcDataToken, type UnsupportedLatch } from "./rpc-errors.js";

// The steps every read command takes around its own call: is this Gateway known
// to refuse it, is there a connection, and read again while the user asks to.
// No `vscode`.

export const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
export const RETRY = "Retry";

/**
 * Says a refusal that stays true until a restart or a reconnect. `quiet` is the
 * one message that is information rather than a warning.
 */
export function tellRefusal(
  ui: Pick<CommandUi, "info" | "warn">,
  message: string,
  quiet?: string,
): void {
  if (message === quiet) void ui.info(message);
  else void ui.warn(message);
}

/**
 * The connected client, or undefined once the user has been told why not: the
 * method is latched as refused, or there is no connection.
 */
export function readyClient<C>(
  deps: Pick<CommandUi, "info" | "warn"> & { client(): C | undefined; latch: UnsupportedLatch },
  method: string,
  quiet?: string,
): C | undefined {
  const latched = deps.latch.get(method);
  if (latched !== undefined) {
    tellRefusal(deps, latched, quiet);
    return undefined;
  }
  const client = deps.client();
  if (client === undefined) void deps.info(NOT_CONNECTED);
  return client;
}

/**
 * `call` under a progress notice, again for as long as `failed` answers true.
 * Only the read sits in the try: what the caller does with the answer is not a
 * failed read, and must not be re-sent.
 */
export async function readWithRetry<T>(
  ui: Pick<CommandUi, "withProgress">,
  title: string,
  call: () => Promise<T>,
  failed: (e: unknown) => Promise<boolean>,
): Promise<T | undefined> {
  for (;;) {
    try {
      return await ui.withProgress(title, call);
    } catch (e) {
      if (!(await failed(e))) return undefined;
    }
  }
}

/** What the log may say about a failed read: its code or token, never its message. */
export function failureTag(e: unknown): string {
  return rpcDataToken(e) ?? (isMethodNotFound(e) ? "-32601" : "no token");
}
