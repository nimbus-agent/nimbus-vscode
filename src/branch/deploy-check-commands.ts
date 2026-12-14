import type { ServiceView } from "@nimbus-dev/client";
import type { CatalogCache } from "../services/catalog-cache.js";
import {
  type DeployCheck,
  type DeployCheckCache,
  deployCheckMarkdown,
} from "../services/deploy-check.js";
import { repoUrn, servicesForRepo } from "../services/repo-urn.js";
import { deployCheckArgs } from "./rows.js";
import type { BranchState } from "./state.js";

/** `createDeclaredServices`' result: the lookup, plus `clear()` for a reconnect or refresh. */
export interface DeclaredServices {
  (state: BranchState): readonly ServiceView[] | undefined;
  /** Forgets every last-known list, so a new Gateway never shows the old one's services. */
  clear(): void;
}

/**
 * The declared services for the branch view's repository, synchronously. The
 * fresh catalog read when there is one; when it has expired, a refill starts
 * (never awaited) and the last list known for that repository stands in, so
 * the group does not vanish and reappear on every TTL. Undefined only when
 * that repository has not been read since the last `clear()`.
 */
export function createDeclaredServices(deps: {
  catalog: Pick<CatalogCache, "peek" | "get">;
}): DeclaredServices {
  const lastKnown = new Map<string, readonly ServiceView[]>();
  const lookup = (state: BranchState): readonly ServiceView[] | undefined => {
    if (state.kind !== "ready") return [];
    const urn = repoUrn(state.forge);
    const read = deps.catalog.peek();
    if (read === undefined) {
      void deps.catalog.get();
      return lastKnown.get(urn);
    }
    const declared = servicesForRepo(read.services, urn).filter((x) => x.declared);
    lastKnown.set(urn, declared);
    return declared;
  };
  return Object.assign(lookup, { clear: () => lastKnown.clear() });
}

export interface OpenDeployCheckDeps {
  catalog: Pick<CatalogCache, "get">;
  deploy: Pick<DeployCheckCache, "get">;
  open(title: string, content: string): Promise<void>;
  message(text: string): void;
  safeUrl(u: string): string | undefined;
}

/** `nimbus.branch.openDeployCheck`: re-reads the check, never trusting the row. */
export async function openDeployCheck(raw: unknown, deps: OpenDeployCheckDeps): Promise<void> {
  const args = deployCheckArgs(raw);
  if (args === undefined) return;
  const [serviceId, branch] = args;
  const catalog = await deps.catalog.get();
  if (catalog.kind !== "ok") {
    deps.message("Nimbus: couldn't read the service catalog.");
    return;
  }
  const service = catalog.read.services.find((x) => x.id === serviceId && x.declared);
  if (service === undefined) {
    deps.message("Nimbus: that service is no longer in the catalog — refresh Your branch.");
    return;
  }
  const check: DeployCheck = await deps.deploy.get(service, branch);
  await deps.open(
    `Deploy check \u2014 ${serviceId}.md`,
    deployCheckMarkdown(serviceId, branch, check, deps.safeUrl),
  );
}
