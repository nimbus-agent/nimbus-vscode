// What every brief renderer shares: the data-gap footer and notes, counting,
// and a link that is only one when its URL is safe.

import type { GapNote } from "@nimbus-dev/client";
import { safeExternalUrl } from "../../branch/safety.js";
import { escapeInline, oneLine, plainLine } from "../../markdown-text.js";

// Shared with the chat participant's ops commands so a data gap reads the same
// wherever a brief is rendered. A thin brief must never read as a confident one.
export function gapsFooter(brief: {
  gaps: readonly { detail: string; remediation?: string }[];
}): string {
  if (brief.gaps.length === 0) return "";
  const parts = brief.gaps.map((g) => {
    const remediation = g.remediation === undefined ? "" : escapeInline(g.remediation);
    const suffix = remediation.length > 0 ? ` (${remediation})` : "";
    return `${escapeInline(g.detail)}${suffix}`;
  });
  return `\n\n_Data gaps: ${parts.join("; ")}_`;
}

/**
 * Gap text made one line and clamped at 500, as the newer tab renderers treat all
 * other Gateway prose. `gapsFooter` escapes it afterwards. Run after
 * `withoutFlagAdvice`, so detection and the log see the whole text.
 */
export function clampGaps(gaps: GapNote[]): GapNote[] {
  return gaps.map((g) =>
    g.remediation === undefined
      ? { ...g, detail: plainLine(g.detail, 500) }
      : { ...g, detail: plainLine(g.detail, 500), remediation: plainLine(g.remediation, 500) },
  );
}

/** The gaps of a brief that are safe to read: a string `detail`, and a string or absent `remediation`. */
export function gapNotes(v: unknown): GapNote[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (g): g is GapNote =>
      typeof g === "object" &&
      g !== null &&
      typeof (g as { detail?: unknown }).detail === "string" &&
      ((g as { remediation?: unknown }).remediation === undefined ||
        typeof (g as { remediation?: unknown }).remediation === "string"),
  );
}

export const FLAG_NOTE =
  "The Gateway left a note that refers to a terminal option; it is in the Nimbus log.";

/** What a tab renderer returns: the Markdown, and the Gateway notes it replaced, for the caller to log. */
export type RenderedBrief = { markdown: string; redacted: string[] };

const FLAG_ADVICE = /--(?:person|service|team)(?![A-Za-z-])/;

/**
 * A gap that tells the user to pass a terminal flag cannot be acted on in the editor.
 * The first such gap becomes `FLAG_NOTE`; later ones are dropped; every original is
 * returned (one line each) so the caller can log it.
 */
export function withoutFlagAdvice(gaps: readonly GapNote[]): {
  gaps: GapNote[];
  redacted: string[];
} {
  const kept: GapNote[] = [];
  const redacted: string[] = [];
  let noted = false;
  for (const g of gaps) {
    const remediation = g.remediation;
    const hit =
      FLAG_ADVICE.test(g.detail) || (remediation !== undefined && FLAG_ADVICE.test(remediation));
    if (!hit) {
      kept.push(g);
      continue;
    }
    const rem = remediation === undefined ? "" : ` (${oneLine(remediation)})`;
    redacted.push(`${oneLine(g.detail)}${rem}`);
    if (!noted) {
      noted = true;
      kept.push({ category: g.category, detail: FLAG_NOTE });
    }
  }
  return { gaps: kept, redacted };
}

export function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

/**
 * A tab's Markdown with its clamped gap footer, and every note the caller must
 * log: those already withheld, then the ones that name a terminal flag.
 */
export function renderedTab(
  lines: readonly string[],
  gaps: readonly GapNote[],
  withheld: readonly string[] = [],
): RenderedBrief {
  const flagged = withoutFlagAdvice(gaps);
  const footer = gapsFooter({ gaps: clampGaps(flagged.gaps) });
  return {
    markdown: `${lines.join("\n").trimEnd()}${footer}\n`,
    redacted: [...withheld, ...flagged.redacted].map((x) => plainLine(x, 500)),
  };
}

/** `title` escaped, and linked only when `url` is http(s). */
export function titledLink(title: string, url: Parameters<typeof safeExternalUrl>[0]): string {
  const label = escapeInline(title);
  const safe = safeExternalUrl(url);
  return safe === undefined ? label : `[${label}](${safe})`;
}

/** "all services", or the one the brief was asked about. */
export function serviceScope(service: string | null): string {
  return service === null ? "all services" : `service \`${escapeInline(service)}\``;
}
