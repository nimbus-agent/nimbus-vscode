import { NimbusClient } from "@nimbus-dev/client";

/**
 * Open the extension's Gateway connection, declared as an `editor` (`session.declareKind` as the
 * first frame). The Gateway serves the owner's reads to an `editor` connection, such as the audit
 * log, consent history, item fetch and PR reviews, and refuses it every approval and owner-only
 * write. Undeclared, the Gateway counts the extension as an unknown local process, and refuses it
 * those reads too. A Gateway too old to know the declaration leaves the connection undeclared, and
 * the open still succeeds.
 *
 * Every request waits up to {@link REQUEST_TIMEOUT_MS}, not the client's 30 s default: a model
 * reply (Suggest a fix, Draft reply, Quick Ask) routinely takes longer, and the client offers no
 * per-call timeout, only this one for the whole connection. The cost: a Gateway that hangs rather
 * than closes makes any request take that long to fail. A Gateway that is not running still fails
 * at once.
 */
export async function openEditorClient(socketPath: string): Promise<NimbusClient> {
  return await NimbusClient.open({
    socketPath,
    kind: "editor",
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
  });
}

/** How long one Gateway request may take before the transport gives up on it. */
export const REQUEST_TIMEOUT_MS = 120_000;
