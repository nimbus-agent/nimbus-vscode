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
 * reply (Suggest a fix, Draft reply, Quick Ask) routinely takes longer. Some calls take a timeout
 * of their own (`agentInvoke` has one); a call that passes none gets this one. The cost: a Gateway
 * that hangs rather than closes makes such a request take that long to fail. A Gateway that is not
 * running still fails at once.
 */
export async function openEditorClient(socketPath: string): Promise<NimbusClient> {
  return await NimbusClient.open({
    socketPath,
    kind: "editor",
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
  });
}

/**
 * How long one Gateway request may take before the transport gives up on it. A little longer than
 * the Gateway's approval prompt (120 s, its `OWNER_PROMPT_TIMEOUT_MS`): this clock starts first,
 * so at 120 s it gave up before the Gateway's own refusal of an unanswered prompt arrived, and
 * that refusal was lost.
 */
export const REQUEST_TIMEOUT_MS = 135_000;
