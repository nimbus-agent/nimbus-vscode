import type { ServiceView } from "@nimbus-dev/client";

/**
 * One line naming a service's owners. A CODEOWNERS state other than
 * `found`/`none` means we do not know, so it is never worded as "unowned".
 */
export function ownersLine(s: ServiceView): string {
  if (s.owners.length > 0) {
    const list = s.owners.map((o) => `${o.value} (${o.source})`).join(", ");
    return `${s.id} — owners: ${list}`;
  }
  if (s.codeowners === "found" || s.codeowners === "none") {
    return `${s.id} — no owner recorded`;
  }
  return `${s.id} — owner unknown — CODEOWNERS ${s.codeowners}`;
}

export function ownerSummary(services: readonly ServiceView[]): string | undefined {
  const first = services[0];
  if (!first) return undefined;
  const rest = services.length - 1;
  return rest > 0 ? `${ownersLine(first)} · +${rest} more` : ownersLine(first);
}
