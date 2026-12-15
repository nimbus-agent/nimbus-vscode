import type { ApprovalProposal } from "@nimbus-dev/client";
import { unlinked } from "../hitl/hitl-typed.js";
import { proposalName } from "./item.js";

// Which proposals deserve a notification. The first read after construction or
// reset() never notifies one by one: it summarises what is already waiting, so
// a connect does not bring a storm. Later reads notify once per new id, and
// several new ids in one read share one notice. Seen ids live in memory only.

export type ApprovalsNotice =
  | { kind: "one"; proposal: ApprovalProposal; total: number }
  | { kind: "many"; count: number }
  | { kind: "summary"; count: number };

export interface NotifyTracker {
  /** Pass the proposals still waiting. */
  observe(proposals: readonly ApprovalProposal[]): ApprovalsNotice | undefined;
  reset(): void;
}

export function createNotifyTracker(max = 1000): NotifyTracker {
  // Insertion-ordered, so the oldest id is the first one dropped.
  let seen = new Set<string>();
  let first = true;
  const remember = (id: string): void => {
    seen.delete(id);
    seen.add(id);
    while (seen.size > max) {
      const oldest = seen.values().next().value;
      if (oldest === undefined) break;
      seen.delete(oldest);
    }
  };
  return {
    observe: (proposals) => {
      const fresh = proposals.filter((p) => !seen.has(p.id));
      for (const p of proposals) remember(p.id);
      if (first) {
        first = false;
        return proposals.length > 0 ? { kind: "summary", count: proposals.length } : undefined;
      }
      const [only] = fresh;
      if (only === undefined) return undefined;
      if (fresh.length === 1) return { kind: "one", proposal: only, total: proposals.length };
      return { kind: "many", count: fresh.length };
    },
    reset: () => {
      seen = new Set();
      first = true;
    },
  };
}

export function noticeText(n: ApprovalsNotice): string {
  if (n.kind === "one")
    // A notification renders [text](target) as a link: the label is the agent's.
    return `An agent is waiting for your approval: ${unlinked(proposalName(n.proposal))}.`;
  return n.count === 1
    ? "1 agent proposal is waiting for your approval."
    : `${n.count} agent proposals are waiting for your approval.`;
}
