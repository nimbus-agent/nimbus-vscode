import type { TribalCluster, TribalListResult } from "@nimbus-dev/client";
import { isEmailShaped, redactAddresses } from "../email-shaped.js";
import {
  clampText,
  escapeInline,
  inlineCode,
  mdLink,
  oneLine,
  plainLine,
} from "../markdown-text.js";
import { formatTabTime } from "../sidebar/relative-time.js";

// Pure: the questions that keep being asked in watched chat channels, as a
// read-only tab. A question is third-party chat text: one line, addresses
// replaced, cut, escaped. No `vscode`.

export const TRIBAL_LIMIT = 500;
const QUESTION_MAX = 300;
const TEXT_MAX = 200;

export function tribalTitle(status?: string): string {
  return status === undefined ? "Repeated questions.md" : `Repeated questions — ${status}.md`;
}

function question(text: string): string {
  const { text: cut, clamped } = clampText(redactAddresses(oneLine(text)), QUESTION_MAX);
  return `${escapeInline(cut)}${clamped ? "…" : ""}`;
}

function counts(list: TribalListResult): string[] {
  const by = new Map<string, number>();
  for (const c of list) {
    const s = String(c.status);
    by.set(s, (by.get(s) ?? 0) + 1);
  }
  return [...by].map(([s, n]) => `- ${escapeInline(plainLine(s, 40))}: ${n}`);
}

function cluster(
  c: TribalCluster,
  now: number,
  safeUrl: (u: string) => string | undefined,
): string[] {
  const where = `${inlineCode(plainLine(redactAddresses(c.platform), TEXT_MAX))} channel ${inlineCode(plainLine(redactAddresses(c.channelId), TEXT_MAX))}`;
  const lines = [
    `- **${question(c.representativeQuestion)}**`,
    `  - asked ${c.occurrenceCount} ${c.occurrenceCount === 1 ? "time" : "times"} · first ${formatTabTime(now, c.firstSeen)} · last ${formatTabTime(now, c.lastSeen)}`,
    `  - ${escapeInline(plainLine(String(c.status), 40))} · ${where}`,
  ];
  if (c.suggestedAt !== null) lines.push(`  - suggested ${formatTabTime(now, c.suggestedAt)}`);
  if (c.capturedPageRef !== null) {
    const link = mdLink(
      "the knowledge-base page",
      isEmailShaped(c.capturedPageRef) ? null : c.capturedPageRef,
      safeUrl,
    );
    const page = link.startsWith("[")
      ? link
      : inlineCode(plainLine(redactAddresses(c.capturedPageRef), TEXT_MAX));
    lines.push(`  - written up: ${page}`);
  }
  return lines;
}

/** `filtered` is true when the list was read for one status. */
export function renderTribal(
  list: TribalListResult,
  filtered: boolean,
  now: number,
  safeUrl: (u: string) => string | undefined,
): string {
  if (list.length === 0) {
    return `${filtered ? "No repeated questions with this status." : "No repeated questions."}\n`;
  }
  const out: string[] = [];
  if (!filtered) out.push("## By status", "", ...counts(list), "");
  out.push("## Questions", "", "Newest last asked first.", "");
  for (const c of list.slice(0, TRIBAL_LIMIT)) out.push(...cluster(c, now, safeUrl));
  if (list.length > TRIBAL_LIMIT) out.push("", `${list.length - TRIBAL_LIMIT} more not shown.`);
  return `${out.join("\n")}\n`;
}
