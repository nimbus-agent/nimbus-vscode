import { NimbusClient } from "@nimbus-dev/client";

/**
 * Open the extension's Gateway connection, declared as an `editor` (`session.declareKind` as the
 * first frame). The Gateway serves the owner's reads to an `editor` connection, such as the audit
 * log, consent history, item fetch and PR reviews, and refuses it every approval and owner-only
 * write. Undeclared, the Gateway counts the extension as an unknown local process, and refuses it
 * those reads too. A Gateway too old to know the declaration leaves the connection undeclared, and
 * the open still succeeds.
 */
export async function openEditorClient(socketPath: string): Promise<NimbusClient> {
  return await NimbusClient.open({ socketPath, kind: "editor" });
}
