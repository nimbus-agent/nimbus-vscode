import type { ConnectorOps } from "../connectors/connector-client.js";
import type { ConnectorOutcome } from "../connectors/outcome.js";
import type { BranchState } from "./state.js";

export const SYNC_POLL_MS = 2_000;
export const SYNC_WAIT_MS = 60_000;

// The CI connector that accompanies a forge's connector. GitLab and Bitbucket
// have none in this release.
const CI_COMPANION: Readonly<Record<string, string>> = { github: "github_actions" };

/** The connectors worth syncing for this branch: the PR's, the run's, deduplicated. */
export function servicesToSync(s: BranchState, configured: readonly string[]): string[] {
  if (s.kind !== "ready") return [];
  const out: string[] = [s.forge.service];
  if (s.run) {
    out.push(s.run.candidate.service);
  } else {
    const companion = CI_COMPANION[s.forge.service];
    if (companion !== undefined && configured.includes(companion)) out.push(companion);
  }
  return [...new Set(out)];
}

interface SyncDeps {
  ops: Pick<ConnectorOps, "sync" | "detail">;
  services: readonly string[];
  now(): number;
  sleep(ms: number): Promise<void>;
}

/**
 * `connectorSync` resolves when a sync STARTS, so completion is observed by
 * polling `detail`. Returns the services whose wait hit the cap.
 */
export async function syncNow(deps: SyncDeps): Promise<{
  outcomes: Array<{ service: string; outcome: ConnectorOutcome }>;
  stillRunning: string[];
}> {
  const { ops, now, sleep } = deps;
  const results = await Promise.all(
    deps.services.map(async (service) => {
      // null: the connector had never synced, so any lastSyncAt is an advance.
      // undefined: the baseline read failed, so an advance cannot be told
      // from a sync that ended long ago, and completion rests on `status` alone.
      let before: number | null | undefined;
      try {
        before = (await ops.detail(service)).lastSyncAt;
      } catch {
        before = undefined;
      }
      const outcome = await ops.sync(service);
      if (outcome.kind !== "applied") return { service, outcome, running: false };
      const deadline = now() + SYNC_WAIT_MS;
      while (true) {
        await sleep(SYNC_POLL_MS);
        try {
          const d = await ops.detail(service);
          const advanced = before !== undefined && (d.lastSyncAt ?? 0) > (before ?? 0);
          if (d.status !== "syncing" || advanced) {
            return { service, outcome, running: false };
          }
        } catch {
          return { service, outcome, running: false };
        }
        if (now() >= deadline) return { service, outcome, running: true };
      }
    }),
  );
  return {
    outcomes: results.map((r) => ({ service: r.service, outcome: r.outcome })),
    stillRunning: results.filter((r) => r.running).map((r) => r.service),
  };
}
