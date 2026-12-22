// Pre-review of a branch's pull request: the URL check and the Markdown render.
// Pure: no `vscode`. The brief is the Gateway's; every string in it is treated as
// untrusted text, and a link appears only if `safeUrl` accepts it.

import type { PrereviewBrief, PrereviewPrRef, RefCandidate } from "@nimbus-dev/client";
import { gapsFooter } from "../briefs/render.js";
import {
  escapeInline,
  inlineCode,
  mdLink,
  oneLine,
  proseLine,
  splitStrippedLines,
} from "../markdown-text.js";
import { formatRelativeTime } from "../sidebar/relative-time.js";

export type PrereviewTarget = { kind: "ok"; url: string } | { kind: "no-pr" } | { kind: "no-url" };

/** What the brief cannot say about a branch that has no pull request. */
export interface DraftNote {
  base: string;
  uncommitted: boolean;
}

const MAX_URL = 2048;
const BODY_CAP = 1200;
const MAX_EXAMPLES = 3;

export function prereviewTarget(pr: RefCandidate | undefined): PrereviewTarget {
  if (pr === undefined) return { kind: "no-pr" };
  const url = pr.url?.trim() ?? "";
  if (url.length === 0 || url.length > MAX_URL) return { kind: "no-url" };
  return { kind: "ok", url };
}

// No `#` or `?`: the read-only opener parses the title into a URI, where either
// would start the fragment or query and cut the tab's name and `.md` suffix.
export function prereviewTitle(brief: PrereviewBrief): string {
  if (brief.target.draft === true) return "Pre-review — your branch.md";
  return brief.target.number === null
    ? "Pre-review.md"
    : `Pre-review — PR ${brief.target.number}.md`;
}

/**
 * A review body as escaped lines, ready to block-quote: control, format and
 * line/paragraph-separator characters stripped per line (line breaks kept), cut
 * on a line boundary at `max` characters, with a closing `… (cut)`.
 */
export function reviewBodyLines(body: string, max: number = BODY_CAP): string[] {
  const raw = splitStrippedLines(body);
  const out: string[] = [];
  let used = 0;
  for (const line of raw) {
    if (used + line.length > max) {
      // A first line that alone exceeds the cap is cut mid-line; otherwise stop at the boundary.
      if (out.length === 0) out.push(escapeInline(line.slice(0, max)));
      out.push("… (cut)");
      return out;
    }
    out.push(escapeInline(line));
    used += line.length + 1;
  }
  return out;
}

/** Gateway prose on one line, with control, format and separator characters stripped, then escaped. */
const prose = (s: string): string => proseLine(s, Number.POSITIVE_INFINITY);

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

function prRef(
  ref: PrereviewPrRef,
  now: number,
  safeUrl: (u: string) => string | undefined,
): string {
  const title = mdLink(prose(ref.title), ref.url, safeUrl);
  return ref.mergedAtMs === null ? title : `${title} · ${formatRelativeTime(now, ref.mergedAtMs)}`;
}

function filesLine(t: PrereviewBrief["target"]): string {
  if (!t.filesCovered) {
    return "Files: the index holds no file list for this PR, so co-change cannot be judged.";
  }
  const base = plural(t.files.length, "file");
  if (!t.filesTruncated) return base;
  return t.apiFileCount === null
    ? `${base} (the list was cut)`
    : `${base} (the list was cut at ${t.apiFileCount})`;
}

function renderCoChangesSection(
  coChanges: PrereviewBrief["coChanges"],
  now: number,
  safeUrl: (u: string) => string | undefined,
): string {
  const co: string[] = ["## Usually changed together"];
  if (coChanges.length === 0) {
    co.push("No co-change pattern met the bar (at least 4 comparable PRs, 60% support).");
    return co.join("\n");
  }
  for (const c of coChanges) {
    co.push(
      `- In ${c.count} of ${c.cohort} merged PRs that changed ${inlineCode(oneLine(c.area))}, ${inlineCode(oneLine(c.companion))} also changed`,
    );
    for (const e of c.examples.slice(0, MAX_EXAMPLES)) co.push(`  - ${prRef(e, now, safeUrl)}`);
  }
  co.push("_Co-change is correlation in merged history, never a rule._");
  return co.join("\n");
}

function renderReviewNotesSection(
  reviewNotes: PrereviewBrief["reviewNotes"],
  subject: string,
  now: number,
  safeUrl: (u: string) => string | undefined,
): string {
  const rv: string[] = ["## What your past reviews said"];
  if (reviewNotes === null) {
    rv.push("This forge's reviews are not indexed (pre-review reads them on GitHub only).");
  } else if (reviewNotes.length === 0) {
    rv.push(`None of your indexed reviews bear on this ${subject}.`);
  } else {
    for (const n of reviewNotes) {
      rv.push(
        `**${prose(n.state)}** · ${formatRelativeTime(now, n.reviewedAtMs)} · ${prRef(n.pr, now, safeUrl)}`,
        ...reviewBodyLines(n.body).map((l) => `> ${l}`),
      );
    }
  }
  return rv.join("\n\n").replaceAll("\n\n> ", "\n> ");
}

function draftLine(note: DraftNote): string {
  const rest = note.uncommitted ? " Uncommitted changes not included." : "";
  return `No pull request yet: its committed changes against ${inlineCode(oneLine(note.base))}.${rest}`;
}

export function renderPrereview(
  brief: PrereviewBrief,
  now: number,
  safeUrl: (u: string) => string | undefined,
  note?: DraftNote,
): string {
  const t = brief.target;
  const num = t.number === null ? "" : `#${t.number} `;
  const heading = mdLink(`${num}${prose(t.title)}`.trim(), t.url, safeUrl);
  const where = t.state === null ? prose(t.repo) : `${prose(t.repo)} · ${prose(t.state)}`;
  const parts: string[] = [`# ${heading}`, `${where}\n\n${filesLine(t)}`];
  if (note !== undefined) parts.push(draftLine(note));

  if (brief.size !== null) {
    const s = brief.size;
    parts.push(
      `${s.total} lines changed; larger than ${s.percentile}% of ${s.comparable} comparable PRs (median ${s.cohortMedian})`,
    );
  }

  parts.push(
    renderCoChangesSection(brief.coChanges, now, safeUrl),
    renderReviewNotesSection(brief.reviewNotes, note === undefined ? "PR" : "branch", now, safeUrl),
  );

  if (brief.reviewTerms.length > 0) {
    parts.push(
      [
        "## Terms you use",
        ...brief.reviewTerms.map(
          (x) => `- ${inlineCode(oneLine(x.term))} × ${plural(x.reviews, "review")}`,
        ),
      ].join("\n"),
    );
  }

  const c = brief.counts;
  const footer = `_${c.historyUsed} used, ${c.historyNoCoverage} with no file coverage; ${plural(c.areasCut, "area")} and ${plural(c.findingsCut, "finding")} cut; ${plural(c.reviewsMatched, "review")} matched; generated ${formatRelativeTime(now, brief.generatedAt)}_`;
  return `${parts.join("\n\n")}\n\n${footer}${gapsFooter(brief)}\n`;
}
