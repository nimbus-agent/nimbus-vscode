import { formatRelativeTime } from "../sidebar/relative-time.js";
import { isFinal, runTitle } from "./ci.js";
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
 *
 * A state carrying a read `error` is ignored outright: it holds no fresh run
 * (only the last one kept, or none at all), so it can neither set the baseline
 * nor be news. Taking a failed FIRST read as the baseline would make the next
 * good read announce a run that finished long ago.
 */
export function createBuildNotifier(now: () => number): {
  observe(s: BranchState): BuildNotice | undefined;
} {
  let baselineKey: string | undefined;
  const settled = new Set<string>();

  return {
    observe(s) {
      if (s.kind !== "ready" || s.error !== undefined) return undefined;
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
        message: `Build ${verb} on ${s.branch}: ${runTitle(candidate.title)} · updated ${age}`,
        runUrl: candidate.url ?? undefined,
      };
    },
  };
}
