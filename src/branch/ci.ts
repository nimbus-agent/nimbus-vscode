import type { IndexedItem, QueryItemsCursor, RefCandidate } from "@nimbus-dev/client";

export type CiConclusion = "success" | "failure" | "cancelled" | "running" | "unknown";

const RECOGNISED: readonly CiConclusion[] = ["success", "failure", "cancelled", "running"];

/** Which run speaks for a push, worst first: one failed run fails the build. */
const PRECEDENCE: readonly CiConclusion[] = ["failure", "running", "cancelled", "success"];

/** A branch lookup (`items.resolve`) lists at most this many runs. */
const RESOLVE_CAP = 5;

/** How far before a full list's oldest run the rest of its push is looked for. */
const WIDEN_MS = 10 * 60_000;

/** Bound on the pages read while widening, so a busy index cannot stall a tick. */
const WIDEN_PAGES = 5;

/** Run states a Gateway may append to a run's title as " — <state>". */
const TITLE_STATES = new Set([
  "success",
  "failure",
  "cancelled",
  "skipped",
  "neutral",
  "timed_out",
  "action_required",
  "stale",
  "startup_failure",
  "in_progress",
  "queued",
  "pending",
  "waiting",
  "requested",
  "completed",
]);

/**
 * A run's title without the state the Gateway appends to it, " — success" once
 * final and " (in_progress)" while running, since every surface shows the
 * conclusion on its own. Any other trailing dash or bracket stays.
 */
export function runTitle(title: string): string {
  const m = / (?:— ([a-z_]+)|\(([a-z_]+)\))$/.exec(title);
  return m !== null && TITLE_STATES.has(m[1] ?? m[2] ?? "") ? title.slice(0, m.index) : title;
}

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
    cursor?: QueryItemsCursor;
  }): Promise<{ items: IndexedItem[]; hasMore?: boolean; nextCursor?: QueryItemsCursor | null }>;
}

export interface ChosenRun {
  readonly candidate: RefCandidate;
  readonly conclusion: CiConclusion;
}

type Meta = Record<string, unknown> | undefined;

function conclusionOf(rawMeta: Meta): CiConclusion {
  const raw: unknown = rawMeta?.["conclusion"];
  return RECOGNISED.find((c) => c === raw) ?? "unknown";
}

function strOf(rawMeta: Meta, key: string): string | undefined {
  const v: unknown = rawMeta?.[key];
  return typeof v === "string" && v !== "" ? v : undefined;
}

/** An indexed run found by widening, in the shape a branch lookup returns. */
function asCandidate(i: IndexedItem): RefCandidate {
  return {
    id: i.indexPrimaryKey,
    service: i.service,
    type: i.itemType,
    title: i.name,
    url: i.url ?? null,
    modified_at: i.modifiedAt ?? 0,
  };
}

/**
 * Runs of commit `sha` in `repo` started up to WIDEN_MS before `until`, read a
 * page at a time. `queryItems` has no repository filter, so the window holds
 * every repository's runs: the commit and repository in rawMeta are what
 * select this push's.
 */
async function pushRuns(
  client: CiQueryLike,
  service: string,
  until: number,
  sha: string,
  repo: string | undefined,
): Promise<IndexedItem[]> {
  const out: IndexedItem[] = [];
  let cursor: QueryItemsCursor | undefined;
  for (let page = 0; page < WIDEN_PAGES; page++) {
    const res = await client.queryItems({
      services: [service],
      types: ["ci_run"],
      sinceMs: until - WIDEN_MS,
      untilMs: until,
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const i of res.items) {
      if (strOf(i.rawMeta, "headSha") !== sha) continue;
      if (repo !== undefined && strOf(i.rawMeta, "repo") !== repo) continue;
      out.push(i);
    }
    if (res.hasMore !== true || !res.nextCursor) break;
    cursor = res.nextCursor;
  }
  return out;
}

/**
 * One exact-timestamp read per distinct time. A window spanning them would
 * fill with other repositories' runs (queryItems has no repository filter)
 * and push these out of the page.
 */
async function readRunMeta(
  client: CiQueryLike,
  service: string,
  runs: readonly RefCandidate[],
): Promise<Map<string, Record<string, unknown>>> {
  const times = [...new Set(runs.map((c) => c.modified_at))];
  const pages = await Promise.all(
    times.map((t) =>
      client.queryItems({
        services: [service],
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
  return metaById;
}

/** Appends the push's runs older than the lookup's window, skipping ones already held. */
async function addEarlierRuns(
  client: CiQueryLike,
  push: ChosenRun[],
  from: { service: string; oldest: ChosenRun; sha: string; repo: string | undefined },
): Promise<void> {
  const seen = new Set(push.map((r) => r.candidate.id));
  const earlier = await pushRuns(
    client,
    from.service,
    from.oldest.candidate.modified_at,
    from.sha,
    from.repo,
  );
  for (const i of earlier) {
    if (seen.has(i.indexPrimaryKey)) continue;
    seen.add(i.indexPrimaryKey);
    push.push({ candidate: asCandidate(i), conclusion: conclusionOf(i.rawMeta) });
  }
}

/**
 * The build for a branch, from its CI-run candidates. One push starts several
 * workflow runs (CI, CodeQL, a CLA check, …), so no single run is "the build":
 * every run of the newest commit is read, and the worst conclusion among them
 * is the build's — the run carrying it is the one shown and linked. A run whose
 * conclusion is not recognised (skipped, neutral) is left out unless nothing
 * else is known. A branch lookup lists at most 5 runs; when all 5 are on that
 * commit the push may have more, so the minutes before them are read for the
 * rest. Without a headSha to group by, the newest run stands alone, as it did
 * before rawMeta reached the editor.
 */
export async function chooseRun(
  client: CiQueryLike,
  candidates: readonly RefCandidate[],
): Promise<ChosenRun | undefined> {
  const sorted = [...candidates].sort((a, b) => b.modified_at - a.modified_at);
  const newest = sorted[0];
  if (newest === undefined) return undefined;
  const runs = sorted.filter((c) => c.service === newest.service);

  const metaById = await readRunMeta(client, newest.service, runs);

  // The commit is the newest run's that names one: a run read without rawMeta
  // must not stand for the push.
  const shaRun = runs.find((c) => strOf(metaById.get(c.id), "headSha") !== undefined);
  const sha = strOf(metaById.get(shaRun?.id ?? ""), "headSha");
  if (shaRun === undefined || sha === undefined) {
    return { candidate: newest, conclusion: conclusionOf(metaById.get(newest.id)) };
  }
  const push = runs
    .filter((c) => strOf(metaById.get(c.id), "headSha") === sha)
    .map((c) => ({ candidate: c, conclusion: conclusionOf(metaById.get(c.id)) }));

  const oldest = push.at(-1);
  if (candidates.length >= RESOLVE_CAP && push.length === runs.length && oldest !== undefined) {
    const repo = strOf(metaById.get(shaRun.id), "repo");
    await addEarlierRuns(client, push, { service: newest.service, oldest, sha, repo });
  }

  for (const level of PRECEDENCE) {
    const hit = push.find((r) => r.conclusion === level);
    if (hit !== undefined) return hit;
  }
  return { candidate: newest, conclusion: "unknown" };
}
