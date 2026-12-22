// "What changed lately": four lanes of dated rows.

import type { ChangelogBrief } from "@nimbus-dev/client";
import { escapeInline } from "../../markdown-text.js";
import { formatRelativeTime } from "../../sidebar/relative-time.js";
import { gapsFooter, plural, serviceScope, titledLink } from "./common.js";

type ChangelogRow = ChangelogBrief["mergedPrs"][number];

function changelogLane(
  heading: string,
  noun: string,
  suffix: string,
  rows: readonly ChangelogRow[],
  total: number,
  now: number,
): string {
  // The suffix follows the pluralised noun: "2 incidents opened", not "2 incident openeds".
  const counted = `${plural(total, noun)}${suffix}`;
  const count = rows.length === total ? counted : `${counted} (showing ${rows.length})`;
  if (rows.length === 0 && total === 0) return `### ${heading}\n_None in this window._`;
  const lines = rows.map((r) => {
    const label = titledLink(r.title, r.url);
    return `- ${label} — ${escapeInline(r.service)}, ${formatRelativeTime(now, r.atMs)}`;
  });
  return `### ${heading}\n${count}\n${lines.join("\n")}`.trimEnd();
}

export function renderChangelog(brief: ChangelogBrief, now: number): string {
  const scope = serviceScope(brief.query.service);
  const c = brief.counts;
  const lanes = [
    changelogLane("Merged PRs", "merged PR", "", brief.mergedPrs, c.mergedPrs, now),
    changelogLane("Deployments", "deployment", "", brief.deployments, c.deployments, now),
    changelogLane(
      "Incidents opened",
      "incident",
      " opened",
      brief.incidentsOpened,
      c.incidentsOpened,
      now,
    ),
    changelogLane(
      "Incidents resolved",
      "incident",
      " resolved",
      brief.incidentsResolved,
      c.incidentsResolved,
      now,
    ),
  ];
  const notes: string[] = [];
  if (brief.nonGithubMergedPrs > 0) {
    notes.push(
      `${plural(brief.nonGithubMergedPrs, "merged PR")} on a forge that records no merge time are not counted`,
    );
  }
  if (brief.indexTimedCount > 0) {
    notes.push(
      `${brief.indexTimedCount} ${brief.indexTimedCount === 1 ? "entry" : "entries"} dated by when the index last wrote it, which can sit in the wrong window`,
    );
  }
  const footer = notes.length === 0 ? "" : `\n\n_${notes.join("; ")}._`;
  return `What changed lately in ${scope}:\n\n${lanes.join("\n\n")}${footer}${gapsFooter(brief)}`;
}
