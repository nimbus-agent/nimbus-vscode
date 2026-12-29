import type { StandupBrief } from "@nimbus-dev/client";
import { inlineCode, mdLink, oneLine, plainLine, proseLine } from "../markdown-text.js";
import { isRec, type Rec } from "../record.js";
import { formatTabTime } from "../sidebar/relative-time.js";
import { list, num } from "./render/fields.js";
import { gapNotes, type RenderedBrief, renderedTab } from "./render.js";
import { whoLines } from "./render-self.js";

// `My standup.md`, from the structured `StandupBrief`. Pure. `identity.personId` is
// never read into the output, and an e-mail-shaped name is never shown. Every field
// is guarded, so an odd Gateway shape degrades to less text rather than a throw.

type Safe = (u: string) => string | undefined;

const SECTIONS: readonly { key: string; heading: string }[] = [
  { key: "prsActive", heading: "Pull requests in progress" },
  { key: "prsMerged", heading: "Merged" },
  { key: "reviews", heading: "Reviews" },
  { key: "ticketsOpened", heading: "Tickets opened" },
  { key: "incidents", heading: "Incidents" },
  { key: "messages", heading: "Messages" },
];

function row(r: Rec, now: number, safe: Safe, groupedReviews: boolean): string {
  const parts = [formatTabTime(now, num(r.atMs))];
  const svc = typeof r.service === "string" ? oneLine(r.service) : "";
  if (svc !== "") parts.push(inlineCode(plainLine(svc, 200)));
  const title = typeof r.title === "string" ? proseLine(r.title, 200) : "";
  parts.push(mdLink(title || "(untitled)", typeof r.url === "string" ? r.url : null, safe));
  const reviews = groupedReviews ? num(r.reviews) : null;
  if (reviews !== null && Number.isInteger(reviews) && reviews > 0) {
    parts.push(`${reviews} ${reviews === 1 ? "review" : "reviews"}`);
  }
  const touch = r.timeBasis === "last_touch" ? " (when the index last touched it)" : "";
  return `- ${parts.join(" · ")}${touch}`;
}

function status(listed: number, count: number | null, threads: number | null): string {
  if (count === null && listed === 0) return "Count unknown.";
  const across = threads !== null && threads > 0 ? `, across ${threads} threads` : "";
  // Rows listed with no count: the listed number is not the total.
  if (count === null) return `Total unknown; showing ${listed}${across}.`;
  if (count === 0) return "None in this window.";
  if (listed === 0) return `${count} in the window, none listed${across}.`;
  if (listed < count) return `Showing ${listed} of ${count}${across}.`;
  return across === "" ? "" : `${count} in the window${across}.`;
}

/** Every section: its heading, its rows, and what the count says about them. */
function sectionLines(brief: Rec, now: number, safeUrl: Safe): string[] {
  const counts = isRec(brief.counts) ? brief.counts : {};
  const out: string[] = [];
  for (const { key, heading } of SECTIONS) {
    const groupedReviews = key === "reviews" && Array.isArray(brief.reviewedPrs);
    const rows = list(groupedReviews ? brief.reviewedPrs : brief[key]);
    out.push(`## ${heading}`, "");
    const threads = key === "messages" ? num(brief.threadCount) : null;
    const line = status(rows.length, num(counts[groupedReviews ? "reviewedPrs" : key]), threads);
    if (rows.length > 0) out.push(...rows.map((r) => row(r, now, safeUrl, groupedReviews)), "");
    if (line !== "") out.push(line, "");
  }
  return out;
}

/** The caveats about dating, uncounted merges and length cuts, each a paragraph. */
function noteLines(brief: Rec): string[] {
  const notes: string[] = [];
  const approx = num(brief.approximateCount) ?? 0;
  if (approx > 0) {
    notes.push(
      `${approx} entries are dated by when the index last touched them, so some may belong outside this window.`,
    );
  }
  const nonGh = num(brief.nonGithubMergedPrs) ?? 0;
  if (nonGh > 0) {
    notes.push(
      `${nonGh} pull requests merged on a forge that records no merge time are not counted here.`,
    );
  }
  const cut = num(brief.truncatedCount) ?? 0;
  if (cut > 0) notes.push(`${cut} more entries were cut for length.`);
  return notes.flatMap((n) => [n, ""]);
}

export function renderStandup(b: StandupBrief, now: number, safeUrl: Safe): RenderedBrief {
  const brief = (isRec(b) ? b : {}) as Rec;
  const query = isRec(brief.query) ? brief.query : {};
  const identity = isRec(brief.identity) ? brief.identity : {};
  const out: string[] = [
    `Since ${formatTabTime(now, num(query.sinceMs))}, up to ${formatTabTime(now, num(query.nowMs))}.`,
    "",
    ...whoLines(
      typeof identity.displayName === "string" ? identity.displayName : null,
      typeof identity.source === "string" ? identity.source : "",
      {
        ...(typeof identity.personRowExists === "boolean"
          ? { personRowExists: identity.personRowExists }
          : {}),
        githubAccount: identity.githubAccount,
      },
    ),
  ];
  out.push(...sectionLines(brief, now, safeUrl), ...noteLines(brief));
  return renderedTab(out, gapNotes(brief.gaps));
}
