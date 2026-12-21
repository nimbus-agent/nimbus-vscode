import type { ServiceView } from "@nimbus-dev/client";
import type { CostRead } from "../cost/cache.js";
import { validateCostTarget } from "../cost/client.js";
import { type CostLine, costLine } from "../cost/line.js";
import type { OncallRead } from "../oncall/now-cache.js";
import { type OncallLine, oncallServiceLine } from "../oncall/service-line.js";
import type { CatalogCache } from "../services/catalog-cache.js";
import { type DeployCheckCache, deployVerdictLine } from "../services/deploy-check.js";
import { ownersLine } from "../services/owners.js";
import { servicesForRepo } from "../services/repo-urn.js";
import { ROW_COMMAND_IDS } from "./protocol.js";
import type { SignalDeps, SignalRow, SignalSection } from "./signals.js";
import { NEEDS_GATEWAY, SECTION_TITLES } from "./signals.js";
import type { ContextSnapshot } from "./snapshot.js";

/** What the Service signal reads; all optional on `SignalDeps` so a bare panel sits it out. */
export interface ServiceSignalDeps {
  readonly catalog: CatalogCache;
  readonly deploy: DeployCheckCache;
  /** The catalog URN of the repository rooted at `repoRoot`, when its forge is known. */
  repoUrn(repoRoot: string): Promise<string | undefined>;
  /** Who is on call for one service (a cached local read); absent, no on-call rows. */
  readonly oncall?: { get(service: string): Promise<OncallRead> };
  /** The service's cost over the last 14 days (a cached local read); absent, no cost rows. */
  readonly cost?: { get(service: string): Promise<CostRead> };
}

const MAX_ROWS = 5;
const MAX_DEPLOY_CHECKS = 3;
/** Counted apart from the deploy checks, declared or not. */
const MAX_ONCALL_LINES = 3;
/**
 * How long the section waits for an on-call read before rendering without its
 * line. The read keeps going into its cache, so the next tick has it; a wedged
 * Gateway must not blank the owner rows until the client times out.
 */
export const ONCALL_LINE_WAIT_MS = 2_000;
/** The same bound for a cost read; its cache's `onDidFill` repaints when a late one lands. */
export const COST_LINE_WAIT_MS = 2_000;
/** Counted apart from the deploy checks and the on-call lines. */
export const MAX_COST_LINES = 3;
const SLOW = Symbol("slow");

function bounded<T>(p: Promise<T>, ms: number): Promise<T | typeof SLOW> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof SLOW>((resolve) => {
    timer = setTimeout(() => resolve(SLOW), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}
const OWNERSHIP_COMMAND = "nimbus.brief.ownership";

export const NO_SERVICE = "No service in the catalog for this repository";
/** An older Gateway with no `services.list`: a fact about it, not an error. */
export const NO_CATALOG = "This Gateway has no service catalog";
/** The detail is logged by the catalog cache; the row never carries the raw RPC message. */
export const CATALOG_FAILED = "Couldn't read the service catalog";
export const TRUNCATED_NOTE =
  "The service list was cut at 1,000; this repository's service may be missing";

export async function serviceSection(
  snapshot: ContextSnapshot,
  deps: SignalDeps,
): Promise<SignalSection> {
  const base = { id: "service" as const, title: SECTION_TITLES.service };
  const services = deps.services;
  if (snapshot.path === undefined) return { ...base, rows: [], empty: "No file open." };
  if (services === undefined) return { ...base, rows: [], empty: NEEDS_GATEWAY, transient: true };
  const root = snapshot.git?.repoRoot;
  const urn = root === undefined ? undefined : await services.repoUrn(root);
  if (urn === undefined) return { ...base, rows: [], empty: NO_SERVICE };
  const result = await services.catalog.get();
  if (result.kind === "disconnected") {
    return { ...base, rows: [], empty: NEEDS_GATEWAY, transient: true };
  }
  if (result.kind === "unsupported") return { ...base, rows: [{ label: NO_CATALOG }] };
  if (result.kind === "failed") {
    return { ...base, rows: [{ label: CATALOG_FAILED, iconId: "error" }], transient: true };
  }
  const matched = servicesForRepo(result.read.services, urn);
  const shown = matched.slice(0, MAX_ROWS);
  const branch = snapshot.git?.branch;
  let checks = 0;
  const oncall = services.oncall;
  const cost = services.cost;
  const now = deps.now();
  let costReads = 0;
  // All three arms start together: the section is re-collected on every tick,
  // so a cold cost read must not wait behind the deploy checks.
  const [details, lines, costs] = await Promise.all([
    Promise.all(
      shown.map(async (s: ServiceView): Promise<string | undefined> => {
        if (!s.declared || branch === undefined || checks >= MAX_DEPLOY_CHECKS) return undefined;
        checks += 1;
        const check = await services.deploy.get(s, branch);
        return deployVerdictLine(check);
      }),
    ),
    Promise.all(
      shown.map(async (s, i): Promise<OncallLine | typeof SLOW | undefined> => {
        if (oncall === undefined || i >= MAX_ONCALL_LINES) return undefined;
        const read = await bounded(oncall.get(s.id), ONCALL_LINE_WAIT_MS);
        return read === SLOW ? SLOW : oncallServiceLine(read, s.id, now);
      }),
    ),
    Promise.all(
      shown.map(async (s): Promise<CostLine | typeof SLOW | undefined> => {
        if (cost === undefined || costReads >= MAX_COST_LINES) return undefined;
        if (validateCostTarget(s.id) !== undefined) return undefined;
        costReads += 1;
        const read = await bounded(cost.get(s.id), COST_LINE_WAIT_MS);
        return read === SLOW ? SLOW : costLine(read);
      }),
    ),
  ]);
  const rows: SignalRow[] = shown.flatMap((s, i): SignalRow[] => {
    const detail = details[i];
    const serviceRow: SignalRow = {
      label: ownersLine(s),
      ...(detail === undefined ? {} : { detail }),
      iconId: "server",
      action: { kind: "command", id: OWNERSHIP_COMMAND },
    };
    const out: SignalRow[] = [serviceRow];
    const line = lines[i];
    if (line !== undefined && line !== SLOW) {
      out.push({
        label: line.label,
        ...(line.detail === undefined ? {} : { detail: line.detail }),
        iconId: line.iconId,
        action: {
          kind: "command",
          id: ROW_COMMAND_IDS.showOncallNowFor,
          args: [{ service: s.id }],
        },
      });
    }
    const c = costs[i];
    if (c !== undefined && c !== SLOW) {
      out.push({
        label: c.label,
        ...(c.detail === undefined ? {} : { detail: c.detail }),
        iconId: c.iconId,
        action: { kind: "command", id: ROW_COMMAND_IDS.showCostFor, args: [{ service: s.id }] },
      });
    }
    return out;
  });
  // A slow read is retried on the next tick; a failed one is a real row.
  const anyLineFailed =
    lines.some((l) => l === SLOW || l?.failed === true) ||
    costs.some((l) => l === SLOW || l?.failed === true);
  if (matched.length > shown.length) rows.push({ label: `+${matched.length - shown.length} more` });
  if (result.read.truncated) rows.push({ label: TRUNCATED_NOTE, iconId: "warning" });
  if (rows.length === 0) return { ...base, rows, empty: NO_SERVICE };
  return anyLineFailed ? { ...base, rows, transient: true } : { ...base, rows };
}
