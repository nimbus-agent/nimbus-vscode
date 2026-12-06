import { formatRelativeTime } from "../sidebar/relative-time.js";
import { isFinal } from "./ci.js";
import type { BranchState } from "./state.js";

export interface BuildNotice {
  readonly ok: boolean;
  readonly message: string;
  readonly runUrl: string | undefined;
}

const VERB: Readonly<Record<string, string>> = {
  success: "passed",
  failure: "failed",
  cancelled: "cancelled",
};

/**
 * Decides when a finished build is worth a notification. The first state seen for a
 * (repoRoot, branch) is only a baseline: a build that was already final then never
 * notifies. A reconnect is handled by the caller creating a fresh notifier.
 */
export function createBuildNotifier(now: () => number): {
  observe(s: BranchState): BuildNotice | undefined;
} {
  let baselineKey: string | undefined;
  const settled = new Set<string>();

  return {
    observe(s) {
      if (s.kind !== "ready") return undefined;
      const key = JSON.stringify([s.repoRoot, s.branch]);
      if (key !== baselineKey) {
        baselineKey = key;
        settled.clear();
        if (s.run && isFinal(s.run.conclusion)) settled.add(s.run.candidate.id);
        return undefined;
      }
      if (!s.run) return undefined;
      const { candidate, conclusion } = s.run;
      const verb = VERB[conclusion];
      if (verb === undefined || !isFinal(conclusion) || settled.has(candidate.id)) return undefined;
      settled.add(candidate.id);
      const age = formatRelativeTime(now(), candidate.modified_at);
      return {
        ok: conclusion === "success",
        message: `Build ${verb} on ${s.branch}: ${candidate.title} · synced ${age}`,
        runUrl: candidate.url ?? undefined,
      };
    },
  };
}
