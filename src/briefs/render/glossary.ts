// The glossary brief: one term, a miss, or the list.

import type { GlossaryBrief } from "@nimbus-dev/client";
import { escapeInline } from "../../markdown-text.js";
import { gapsFooter, plural, titledLink } from "./common.js";

type GlossaryEntryRow = GlossaryBrief["entries"][number];

function glossaryEntry(e: GlossaryEntryRow, full: boolean): string {
  const head = `- **${escapeInline(e.term)}** — in ${plural(e.docFreq, "document")}, across ${plural(e.serviceSpread, "service")}`;
  const lines = [head];
  if (e.definition === null || e.definition.length === 0) {
    lines.push("  - No definition yet.");
  } else {
    const sourceSuffix =
      e.definitionSource === null ? "" : ` _(${escapeInline(e.definitionSource)})_`;
    lines.push(`  - ${escapeInline(e.definition)}${sourceSuffix}`);
  }
  if (full) {
    if (e.synonyms.length > 0) {
      lines.push(`  - Also called: ${e.synonyms.map((s) => escapeInline(s)).join(", ")}`);
    }
    if (e.nearMisses.length > 0) {
      lines.push(
        `  - Not to be confused with: ${e.nearMisses.map((s) => escapeInline(s)).join(", ")}`,
      );
    }
    if (e.topSources.length > 0) {
      const links = e.topSources.map((s) => titledLink(s.title, s.url));
      lines.push(`  - Sources: ${links.join(", ")}`);
    }
  }
  return lines.join("\n");
}

function glossaryStats(brief: GlossaryBrief): string {
  const s = brief.stats;
  const parts = [`${s.total} known`];
  if (s.hidden !== undefined) parts.push(`${s.hidden} hidden`);
  parts.push(`${s.manual} manual`);
  if (s.agent !== undefined) parts.push(`${s.agent} agent-captured`);
  parts.push(`${s.pending} pending`, `${s.vetoed} vetoed`);
  return `_Glossary: ${parts.join(", ")}._`;
}

function renderGlossaryTerm(brief: GlossaryBrief, term: string | undefined): string {
  if (brief.entries.length === 0) {
    return `**${term ?? "That term"}** is not in the glossary.`;
  }
  const header = brief.matchedVia === "synonym" ? "Matched _(matched as a synonym)_.\n\n" : "";
  const entriesText = brief.entries.map((e) => glossaryEntry(e, true)).join("\n");
  return `${header}${entriesText}`;
}

export function renderGlossary(brief: GlossaryBrief): string {
  const stats = glossaryStats(brief);
  const term = brief.query.term === null ? undefined : escapeInline(brief.query.term);
  let body: string;
  if (brief.mode === "miss") {
    const suggestionLines = brief.suggestions.map((s) => `- ${escapeInline(s)}`).join("\n");
    const suggestions =
      brief.suggestions.length === 0 ? "" : `\n\nDid you mean:\n${suggestionLines}`;
    body = `**${term ?? "That term"}** is not in the glossary.${suggestions}`;
  } else if (brief.mode === "term") {
    body = renderGlossaryTerm(brief, term);
  } else if (brief.entries.length === 0) {
    body = "The glossary is empty.";
  } else {
    body = `Glossary terms:\n\n${brief.entries.map((e) => glossaryEntry(e, false)).join("\n")}`;
  }
  return `${body}\n\n${stats}${gapsFooter(brief)}`;
}
