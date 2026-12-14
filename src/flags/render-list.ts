import type { FlagsListResult, FlagView } from "@nimbus-dev/client";
import { escapeInline } from "../markdown-text.js";

function row(f: FlagView, safeUrl: (u: string) => string | undefined): string {
  const key = escapeInline(f.key);
  const safe = f.url === null ? undefined : safeUrl(f.url);
  const head = safe === undefined ? key : `[${key}](${safe.replace(/\)/g, "%29")})`;
  const bits = [escapeInline(f.service)];
  if (f.title !== "" && f.title !== f.key) bits.push(escapeInline(f.title));
  if (f.environments.length > 0) bits.push(f.environments.map(escapeInline).join(", "));
  if (f.updatedAt !== null)
    bits.push(`changed ${new Date(f.updatedAt).toISOString().slice(0, 10)}`);
  if (f.rules.length > 0) bits.push(`rule: ${f.rules.map(escapeInline).join(", ")}`);
  return `- ${head} — ${bits.join(" · ")}`;
}

/**
 * Untrusted-safe Markdown for the flag list tab: every Gateway string escaped,
 * links only through `safeUrl`, stale flags first. The gateway orders by
 * provider then key, so when `matched` exceeds what came back the shown stale
 * rows may be fewer than the report's count; the tab says so.
 */
export function renderFlagList(
  service: string | undefined,
  result: FlagsListResult,
  _now: number,
  safeUrl: (u: string) => string | undefined,
): string {
  const r = result.report;
  const cannot = Object.values(r.cannotJudge).reduce((a, b) => a + b, 0);
  const out = [
    `# Feature flags: ${service === undefined ? "all services" : escapeInline(service)}`,
    "",
  ];
  out.push(
    `${r.stale} stale · ${r.fresh} fresh · ${r.unverifiable} unverifiable · ${cannot} cannot judge · ${r.archived} archived · ${r.notApplicable} not applicable (stale after ${result.staleAfterDays} days)`,
    "",
  );
  if (result.matched > result.flags.length) {
    out.push(
      `Showing ${result.flags.length} of ${result.matched} flags, in the Gateway's order (provider, then key), so the stale flags listed may be fewer than the ${r.stale} counted above.`,
      "",
    );
  }
  if (result.note !== undefined) out.push(escapeInline(result.note), "");
  const stale = result.flags.filter((f) => f.verdict === "stale");
  const rest = result.flags.filter((f) => f.verdict !== "stale");
  if (stale.length > 0) out.push("## Stale", "", ...stale.map((f) => row(f, safeUrl)), "");
  if (rest.length > 0) out.push("## Other flags", "", ...rest.map((f) => row(f, safeUrl)), "");
  if (result.flags.length === 0) out.push("No flags to show.", "");
  return out.join("\n");
}
