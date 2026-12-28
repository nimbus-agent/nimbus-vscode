import { safeExternalUrl } from "./branch/safety.js";
import { stripControls } from "./markdown-text.js";
import type { RankedResult } from "./search.js";
import { formatAge } from "./sidebar/relative-time.js";

function oneLine(s: string): string {
  return stripControls(s).replace(/\s+/g, " ").trim();
}

/** Plain-text preview of one search result; never HTML, never a command. */
export function renderSearchPreview(r: RankedResult, now: number): string {
  const lines: string[] = [oneLine(r.name)];
  const meta: string[] = [];
  if (r.service.length > 0) meta.push(oneLine(r.service));
  if (r.itemType !== undefined && r.itemType.length > 0) meta.push(oneLine(r.itemType));
  if (r.modifiedAt !== undefined) {
    const d = new Date(r.modifiedAt);
    if (!Number.isNaN(d.getTime())) {
      meta.push(`modified ${d.toISOString().slice(0, 10)} (${formatAge(now - r.modifiedAt)})`);
    }
  }
  const metaLine = meta.filter((m) => m.length > 0).join(" · ");
  if (metaLine.length > 0) lines.push(metaLine);
  const snippet = r.rawSnippet === undefined ? "" : stripControls(r.rawSnippet).trim();
  if (snippet.length > 0) lines.push("", snippet);
  const source = safeExternalUrl(r.url);
  const extras: string[] = [];
  if (source !== undefined) extras.push(`Source: ${oneLine(source)}`);
  const also = [...new Set((r.duplicates ?? []).map(oneLine).filter((d) => d.length > 0))];
  if (also.length > 0) extras.push(`Also in: ${also.join(", ")}`);
  if (extras.length > 0) lines.push("", ...extras);
  return lines.join("\n");
}
