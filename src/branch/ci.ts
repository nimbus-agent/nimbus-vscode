import type { IndexedItem, RefCandidate } from "@nimbus-dev/client";

export type CiConclusion = "success" | "failure" | "cancelled" | "running" | "unknown";

const RECOGNISED: readonly CiConclusion[] = ["success", "failure", "cancelled", "running"];

/** Which run speaks for a push, worst first: one failed run fails the build. */
const PRECEDENCE: readonly CiConclusion[] = ["failure", "running", "cancelled", "success"];

/** How many of the branch's newest runs are read; a push rarely starts more. */
const MAX_RUNS = 10;

export function isFinal(c: CiConclusion): boolean {
  return c === "success" || c === "failure" || c === "cancelled";
}

/** Structural: the real `NimbusClient` satisfies it (`QueryItemsParams` is not exported). */
export interface CiQueryLike {
  queryItems(p: {
    services?: string[];
    types?: string[];
    sinceMs?: number;
    untilMs?: number;
    limit?: number;
  }): Promise<{ items: IndexedItem[] }>;
}

export interface ChosenRun {
  readonly candidate: RefCandidate;
  readonly conclusion: CiConclusion;
}

function conclusionOf(rawMeta: Record<string, unknown> | undefined): CiConclusion {
  const raw: unknown = rawMeta?.["conclusion"];
  return RECOGNISED.find((c) => c === raw) ?? "unknown";
}

function headShaOf(rawMeta: Record<string, unknown> | undefined): string | undefined {
  const sha: unknown = rawMeta?.["headSha"];
  return typeof sha === "string" && sha !== "" ? sha : undefined;
}

/**
 * The build for a branch, from its CI-run candidates. One push starts several
 * workflow runs (CI, CodeQL, a CLA check, …), so no single run is "the build":
 * every run of the newest commit among the branch's 10 newest runs is read, and
 * the worst conclusion among them is the build's — the run carrying it is the
 * one shown and linked. A run
 * whose conclusion is not recognised (skipped, neutral) is left out unless
 * nothing else is known. Without a headSha to group by, the newest run stands
 * alone, as it did before rawMeta reached the editor.
 */
export async function chooseRun(
  client: CiQueryLike,
  candidates: readonly RefCandidate[],
): Promise<ChosenRun | undefined> {
  const sorted = [...candidates].sort((a, b) => b.modified_at - a.modified_at);
  const newest = sorted[0];
  if (newest === undefined) return undefined;
  const runs = sorted.filter((c) => c.service === newest.service).slice(0, MAX_RUNS);

  // One exact-timestamp read per distinct time. A window spanning them would be
  // shorter to write but wrong: queryItems has no repository filter, so other
  // repositories' runs in between fill the page and push these out of it.
  const times = [...new Set(runs.map((c) => c.modified_at))];
  const pages = await Promise.all(
    times.map((t) =>
      client.queryItems({
        services: [newest.service],
        types: ["ci_run"],
        sinceMs: t,
        untilMs: t,
        limit: 50,
      }),
    ),
  );
  const metaById = new Map<string, Record<string, unknown>>();
  for (const { items } of pages) {
    for (const i of items) if (i.rawMeta !== undefined) metaById.set(i.indexPrimaryKey, i.rawMeta);
  }

  // The commit is the newest run's that names one: a run read without rawMeta
  // must not stand for the push.
  const sha = runs.map((c) => headShaOf(metaById.get(c.id))).find((h) => h !== undefined);
  if (sha === undefined) {
    return { candidate: newest, conclusion: conclusionOf(metaById.get(newest.id)) };
  }
  const push = runs
    .filter((c) => headShaOf(metaById.get(c.id)) === sha)
    .map((c) => ({ candidate: c, conclusion: conclusionOf(metaById.get(c.id)) }));
  for (const level of PRECEDENCE) {
    const hit = push.find((r) => r.conclusion === level);
    if (hit !== undefined) return hit;
  }
  return { candidate: newest, conclusion: "unknown" };
}
