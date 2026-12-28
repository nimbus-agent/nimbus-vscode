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
 * refusal `latched` for this read, or no connection.
 */
export function clientUnlessRefused<C>(
  deps: Pick<CommandUi, "info" | "warn"> & { client(): C | undefined },
  latched: string | undefined,
  quiet?: string,
): C | undefined {
  if (latched !== undefined) {
    tellRefusal(deps, latched, quiet);
    return undefined;
  }
  const client = deps.client();
  if (client === undefined) void deps.info(NOT_CONNECTED);
  return client;
}

/**
 * {@link clientUnlessRefused} for a read about something picked from `origin`:
 * once that connection is replaced, the id is not re-sent to another Gateway.
 */
export function clientStillFrom<C>(
  deps: Pick<CommandUi, "info" | "warn"> & { client(): C | undefined },
  latched: string | undefined,
  origin: C | undefined,
  changed: string,
): C | undefined {
  const client = clientUnlessRefused(deps, latched);
  if (client !== undefined && origin !== undefined && client !== origin) {
    void deps.warn(changed);
    return undefined;
  }
  return client;
}

/** {@link clientUnlessRefused} for a read latched under its method's name. */
export function readyClient<C>(
  deps: Pick<CommandUi, "info" | "warn"> & { client(): C | undefined; latch: UnsupportedLatch },
  method: string,
  quiet?: string,
): C | undefined {
  return clientUnlessRefused(deps, deps.latch.get(method), quiet);
}

/** True, after warning with `changed`, when `used` is no longer the connection, gone or replaced. */
export function warnIfReplaced<C>(
  deps: Pick<CommandUi, "warn"> & { client(): C | undefined },
  used: C,
  changed: string,
): boolean {
  if (deps.client() === used) return false;
  void deps.warn(changed);
  return true;
}

/**
 * True, after saying so, when `used` is no longer the connection: what was
 * picked from it, or what it answered, says nothing about another Gateway.
 */
export function connectionReplaced<C>(
  deps: Pick<CommandUi, "info" | "warn"> & { client(): C | undefined },
  used: C,
  changed: string,
): boolean {
  const current = deps.client();
  if (current === used) return false;
  if (current === undefined) void deps.info(NOT_CONNECTED);
  else void deps.warn(changed);
  return true;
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

export interface LatchedRead<C> {
  /** The Gateway method, as the log names it. */
  method: string;
  /** The key its refusal is latched under. */
  latchKey: string;
  /** The connection the read went through. */
  origin: C;
  /** The sentence for a refusal that will not change; undefined for any other failure. */
  refusal(e: unknown): string | undefined;
  /** The refusal that is information rather than a warning. */
  quiet: string;
  /** What to say about any other failure, beside Retry. */
  failed: string;
}

/**
 * Says what a failed read means; true when the user asked to retry on the same
 * connection. A connection replaced meanwhile says nothing and latches nothing.
 */
export async function latchedReadFailed<C>(
  deps: Pick<CommandUi, "info" | "warn" | "error"> & {
    client(): C | undefined;
    latch: UnsupportedLatch;
    log: { warn(m: string): void };
  },
  e: unknown,
  read: LatchedRead<C>,
): Promise<boolean> {
  const replaced = deps.client() !== read.origin;
  const suffix = replaced ? ", connection replaced" : "";
  deps.log.warn(`${read.method} failed (${failureTag(e)}${suffix})`);
  if (replaced) return false;
  const refused = read.refusal(e);
  if (refused !== undefined) {
    deps.latch.set(read.latchKey, refused);
    tellRefusal(deps, refused, read.quiet);
    return false;
  }
  return (await deps.error(read.failed, RETRY)) === RETRY && deps.client() === read.origin;
}

/** What the log may say about a failed read: its code or token, never its message. */
function failureTag(e: unknown): string {
  return rpcDataToken(e) ?? (isMethodNotFound(e) ? "-32601" : "no token");
}
