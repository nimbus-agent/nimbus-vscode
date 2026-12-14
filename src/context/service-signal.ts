import type { ServiceView } from "@nimbus-dev/client";
import type { CatalogCache } from "../services/catalog-cache.js";
import { type DeployCheckCache, deployVerdictLine } from "../services/deploy-check.js";
import { ownersLine } from "../services/owners.js";
import { servicesForRepo } from "../services/repo-urn.js";
import type { SignalDeps, SignalRow, SignalSection } from "./signals.js";
import { NEEDS_GATEWAY, SECTION_TITLES } from "./signals.js";
import type { ContextSnapshot } from "./snapshot.js";

/** What the Service signal reads; all optional on `SignalDeps` so a bare panel sits it out. */
export interface ServiceSignalDeps {
  readonly catalog: CatalogCache;
  readonly deploy: DeployCheckCache;
  /** The catalog URN of the repository rooted at `repoRoot`, when its forge is known. */
  repoUrn(repoRoot: string): Promise<string | undefined>;
}

const MAX_ROWS = 5;
const MAX_DEPLOY_CHECKS = 3;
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
  const details = await Promise.all(
    shown.map(async (s: ServiceView): Promise<string | undefined> => {
      if (!s.declared || branch === undefined || checks >= MAX_DEPLOY_CHECKS) return undefined;
      checks += 1;
      const check = await services.deploy.get(s, branch);
      return deployVerdictLine(check);
    }),
  );
  const rows: SignalRow[] = shown.map((s, i) => {
    const detail = details[i];
    return {
      label: ownersLine(s),
      ...(detail === undefined ? {} : { detail }),
      iconId: "server",
      action: { kind: "command", id: OWNERSHIP_COMMAND },
    };
  });
  if (matched.length > shown.length) rows.push({ label: `+${matched.length - shown.length} more` });
  if (result.read.truncated) rows.push({ label: TRUNCATED_NOTE, iconId: "warning" });
  if (rows.length === 0) return { ...base, rows, empty: NO_SERVICE };
  return { ...base, rows };
}
