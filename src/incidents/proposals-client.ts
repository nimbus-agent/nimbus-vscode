import type { IncidentProposalsResult } from "@nimbus-dev/client";

// The one file that names the proposals read. It always sends `store: false`:
// on a Gateway before Nimbus#2483 listing proposals stored them, so the editor
// reads them only on 12.13.0 or later (the version gate in `commands.ts`), and
// says so if a result still shows they were stored. Only `commands.ts` imports
// this file; `test/unit/egress-choke-point-features.test.ts` checks both. No `vscode`.

/** The latch key, so the wire name lives only here. */
export const PROPOSALS_METHOD = "incident.proposals";

export interface ProposalsClientLike {
  incidentProposals(p: { id: string; store: false }): Promise<IncidentProposalsResult>;
}

/**
 * The record's proposals, listed without storing, or a rejection after
 * `timeoutMs`. The timer is cleared when the read settles, and a rejection
 * arriving after the timeout is swallowed.
 */
export function readProposals(
  c: ProposalsClientLike,
  id: string,
  timeoutMs: number,
): Promise<IncidentProposalsResult> {
  const call = c.incidentProposals({ id, store: false });
  call.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), timeoutMs);
  });
  return Promise.race([call, timeout]).finally(() => clearTimeout(timer));
}
