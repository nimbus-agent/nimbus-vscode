// Pre-review of a branch's pull request: the URL check and the Markdown render.
// Pure: no `vscode`. The brief is the Gateway's; every string in it is treated as
// untrusted text, and a link appears only if `safeUrl` accepts it.

import type { PrereviewBrief, PrereviewPrRef, RefCandidate } from "@nimbus-dev/client";
import { gapsFooter } from "../briefs/render.js";
import { escapeInline, inlineCode, oneLine } from "../markdown-text.js";
import { formatRelativeTime } from "../sidebar/relative-time.js";

export type PrereviewTarget = { kind: "ok"; url: string } | { kind: "no-pr" } | { kind: "no-url" };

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
  const raw = body
    .split(/\r\n|\r|\n|\u2028|\u2029/)
    .map((l) => l.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " "));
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
const prose = (s: string): string => escapeInline(oneLine(s));

function link(
  text: string,
  url: string | null,
  safeUrl: (u: string) => string | undefined,
): string {
  const safe = url === null ? undefined : safeUrl(url);
  return safe === undefined ? text : `[${text}](${safe.replace(/\)/g, "%29")})`;
}

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

function prRef(
  ref: PrereviewPrRef,
  now: number,
  safeUrl: (u: string) => string | undefined,
): string {
  const title = link(prose(ref.title), ref.url, safeUrl);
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

export function renderPrereview(
  brief: PrereviewBrief,
  now: number,
  safeUrl: (u: string) => string | undefined,
): string {
  const t = brief.target;
  const num = t.number === null ? "" : `#${t.number} `;
  const heading = link(`${num}${prose(t.title)}`.trim(), t.url, safeUrl);
  const where = t.state === null ? prose(t.repo) : `${prose(t.repo)} · ${prose(t.state)}`;
  const parts: string[] = [`# ${heading}`, `${where}\n\n${filesLine(t)}`];

  if (brief.size !== null) {
    const s = brief.size;
    parts.push(
      `${s.total} lines changed; larger than ${s.percentile}% of ${s.comparable} comparable PRs (median ${s.cohortMedian})`,
    );
  }

  const co: string[] = ["## Usually changed together"];
  if (brief.coChanges.length === 0) {
    co.push("No co-change pattern met the bar (at least 4 comparable PRs, 60% support).");
  } else {
    for (const c of brief.coChanges) {
      co.push(
        `- In ${c.count} of ${c.cohort} merged PRs that changed ${inlineCode(oneLine(c.area))}, ${inlineCode(oneLine(c.companion))} also changed`,
      );
      for (const e of c.examples.slice(0, MAX_EXAMPLES)) co.push(`  - ${prRef(e, now, safeUrl)}`);
    }
    co.push("_Co-change is correlation in merged history, never a rule._");
  }
  parts.push(co.join("\n"));

  const rv: string[] = ["## What your past reviews said"];
  if (brief.reviewNotes === null) {
    rv.push("This forge's reviews are not indexed (pre-review reads them on GitHub only).");
  } else if (brief.reviewNotes.length === 0) {
    rv.push("None of your indexed reviews bear on this PR.");
  } else {
    for (const n of brief.reviewNotes) {
      rv.push(
        `**${prose(n.state)}** · ${formatRelativeTime(now, n.reviewedAtMs)} · ${prRef(n.pr, now, safeUrl)}`,
        ...reviewBodyLines(n.body).map((l) => `> ${l}`),
      );
    }
  }
  parts.push(rv.join("\n\n").replace(/\n\n> /g, "\n> "));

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
