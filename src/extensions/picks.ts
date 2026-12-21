import type {
  RegistryQuality,
  RegistrySearchHit,
  RegistryVerifiedPublisher,
} from "@nimbus-dev/client";
import { isEmailShaped } from "../email-shaped.js";
import { noCodicons, plainLine } from "../markdown-text.js";

// Pure: the search's query check and its hits as pick items. Every Gateway
// string is one plain line with codicons escaped, and no e-mail-shaped value is
// shown. No `vscode`.

const QUERY_MAX = 200;
const TEXT_MAX = 120;
export const NAME_NOT_SHOWN = "an extension (name not shown)";
export const PUBLISHER_NOT_SHOWN = "a publisher (name not shown)";

export function validateQuery(v: string): string | undefined {
  const q = v.trim();
  if (q.length === 0) return "Type part of an extension's id, name or publisher.";
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(q)) return "One line, without control characters.";
  if (q.length > QUERY_MAX) return `At most ${QUERY_MAX} characters.`;
  return undefined;
}

function usable(s: string): boolean {
  return s.trim().length > 0 && !isEmailShaped(s);
}

/** What to call an entry: its name, else its id, else a fallback. */
export function shownName(h: { name: string; id: string }): string {
  if (usable(h.name)) return plainLine(h.name, TEXT_MAX);
  if (usable(h.id)) return plainLine(h.id, TEXT_MAX);
  return NAME_NOT_SHOWN;
}

export function publisherText(
  verified: RegistryVerifiedPublisher | null,
  publisherId: string,
): string {
  if (verified !== null && usable(verified.github))
    return `github ${plainLine(verified.github, TEXT_MAX)}`;
  if (usable(publisherId)) return plainLine(publisherId, TEXT_MAX);
  return PUBLISHER_NOT_SHOWN;
}

export function qualityText(q: RegistryQuality | null): string {
  if (q === null) return "not scored";
  // The Gateway scores 0-100 (12.7.4 sends 100 for 7 of 7), as its CLI shows N/100.
  return `quality ${Math.round(q.score)}/100 (${q.passed}/${q.cases})`;
}

function shown(s: string): string {
  return usable(s) ? plainLine(s, TEXT_MAX) : "(not shown)";
}

function versionsText(h: RegistrySearchHit): string {
  const parts = [h.latestStable === null ? "no stable version" : `stable ${shown(h.latestStable)}`];
  if (h.latestBeta !== null) parts.push(`beta ${shown(h.latestBeta)}`);
  return parts.join(" · ");
}

export type HitItem = {
  label: string;
  description: string;
  detail: string;
  hit: RegistrySearchHit;
};

export function hitItems(hits: readonly RegistrySearchHit[]): HitItem[] {
  return hits.map((h) => {
    const detail = [
      versionsText(h),
      publisherText(h.verifiedPublisher, h.publisherId),
      qualityText(h.quality),
    ];
    if (h.blocked) detail.push("blocked");
    return {
      label: noCodicons(shownName(h)),
      description: noCodicons(`${shown(h.id)} · ${shown(h.registry)}`),
      detail: noCodicons(detail.join(" · ")),
      hit: h,
    };
  });
}
