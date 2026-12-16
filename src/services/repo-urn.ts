import type { ServiceView } from "@nimbus-dev/client";
import type { ForgeRepo } from "../branch/remote.js";

/** Code-unit order; never a bare `.sort()` on strings. */
export function codeUnitCompare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function repoUrn(forge: ForgeRepo): string {
  return `${forge.service}:${forge.repo}`;
}

/** Services listing `urn` (case-insensitive), declared first, then by id. */
export function servicesForRepo(services: readonly ServiceView[], urn: string): ServiceView[] {
  const want = urn.toLowerCase();
  return services
    .filter((s) => s.repos.some((r) => r.toLowerCase() === want))
    .sort((a, b) => {
      if (a.declared !== b.declared) return a.declared ? -1 : 1;
      return codeUnitCompare(a.id, b.id);
    });
}
