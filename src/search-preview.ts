import { safeExternalUrl } from "./branch/safety.js";
import type { RankedResult } from "./search.js";

const DAY_MS = 86_400_000;

// Everything below U+0020 except \n and \t, plus DEL and the C1 range.
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

function stripControl(s: string): string {
  return s.replace(CONTROL, "");
}

function oneLine(s: string): string {
  return stripControl(s).replace(/\s+/g, " ").trim();
}

function relative(deltaMs: number): string {
  if (deltaMs < 0) return "in the future";
  const days = Math.floor(deltaMs / DAY_MS);
  if (days < 1) return "today";
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  if (days < 365) {
    const m = Math.floor(days / 30);
    return `${m} month${m === 1 ? "" : "s"} ago`;
  }
  const y = Math.floor(days / 365);
  return `${y} year${y === 1 ? "" : "s"} ago`;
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
      meta.push(`modified ${d.toISOString().slice(0, 10)} (${relative(now - r.modifiedAt)})`);
    }
  }
  const metaLine = meta.filter((m) => m.length > 0).join(" · ");
  if (metaLine.length > 0) lines.push(metaLine);
  const snippet = r.rawSnippet === undefined ? "" : stripControl(r.rawSnippet).trim();
  if (snippet.length > 0) lines.push("", snippet);
  const source = safeExternalUrl(r.url);
  const extras: string[] = [];
  if (source !== undefined) extras.push(`Source: ${oneLine(source)}`);
  const also = [...new Set((r.duplicates ?? []).map(oneLine).filter((d) => d.length > 0))];
  if (also.length > 0) extras.push(`Also in: ${also.join(", ")}`);
  if (extras.length > 0) lines.push("", ...extras);
  return lines.join("\n");
}
