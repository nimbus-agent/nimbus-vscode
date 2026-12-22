// The secret-scan results tab. Pure: no `vscode`. `context_snippet` never reaches here.

import type { SecurityScanOutcome } from "@nimbus-dev/client";
import { escapeInline, inlineCode, oneLine } from "../markdown-text.js";
import { codeUnitCompare } from "../services/repo-urn.js";
import { nothingIndexed, type ScanFinding, type ScanScope, scopeLabel } from "./scope.js";

export type FindingLocation =
  /** `startLine` is the match's own line when `exact`, else where its indexed excerpt begins. */
  | { kind: "code"; repoRoot: string; file: string; startLine: number; exact?: true }
  | { kind: "unknown"; reason: "not-looked-up" | "changed" | "no-metadata" | "unsupported" }
  | { kind: "none" };

export type LocatedFinding = {
  finding: ScanFinding;
  location: FindingLocation;
  openable: boolean;
};

export const SCAN_SHOWN_MAX = 500;

const CATEGORY_RANK = new Map<string, number>([
  ["private_key", 0],
  ["api_key", 1],
  ["token", 2],
]);

function rank(category: string): number {
  return CATEGORY_RANK.get(category) ?? 3;
}

export function sortFindings(rows: readonly LocatedFinding[]): LocatedFinding[] {
  return [...rows].sort((a, b) => {
    const byCat = rank(a.finding.pattern_category) - rank(b.finding.pattern_category);
    if (byCat !== 0) return byCat;
    if (a.openable !== b.openable) return a.openable ? -1 : 1;
    const bySvc = codeUnitCompare(a.finding.service, b.finding.service);
    if (bySvc !== 0) return bySvc;
    return codeUnitCompare(a.finding.title, b.finding.title);
  });
}

export function scanTitle(scope: ScanScope): string {
  return `Secret scan — ${scopeLabel(scope)}.md`;
}

function isoDate(ms: number | null): string | undefined {
  if (ms === null) return undefined;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function relative(ms: number, now: number): string {
  const secs = Math.max(0, Math.round((now - ms) / 1000));
  if (secs < 60) return "just now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** Percent-encodes `(`, `)` and whitespace as UTF-8, so a URL cannot end a Markdown link early. */
function encodeLinkChars(u: string): string {
  // encodeURIComponent leaves parentheses alone, so they are spelled out.
  return u.replace(/[()\s]/g, (c) => {
    if (c === "(") return "%28";
    if (c === ")") return "%29";
    return encodeURIComponent(c);
  });
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Why a finding's location is unknown, in words; shared by the tab and Go to. */
export function unknownLocationText(
  reason: Extract<FindingLocation, { kind: "unknown" }>["reason"],
): string {
  switch (reason) {
    case "not-looked-up":
      return "location not looked up (more than the editor resolves per scan)";
    case "changed":
      return "location unknown — the item has changed since it was scanned";
    case "unsupported":
      return "location unknown — this Gateway does not return it";
    case "no-metadata":
      return "location unknown";
  }
}

function locationText(f: LocatedFinding, safeUrl: (u: string) => string | undefined): string {
  const loc = f.location;
  switch (loc.kind) {
    case "code": {
      const near = loc.exact === true ? "" : "near ";
      const base = `${inlineCode(oneLine(loc.file))} ${near}line ${loc.startLine}`;
      return f.openable ? base : `${base} (not in this window)`;
    }
    case "unknown":
      return unknownLocationText(loc.reason);
    case "none": {
      const url = f.finding.url === null ? undefined : safeUrl(f.finding.url);
      return url === undefined ? "no link" : `[open link](${encodeLinkChars(url)})`;
    }
  }
}

function renderBlameLine(blame: NonNullable<ScanFinding["blame"]>): string {
  const parts: string[] = [];
  if (blame.author_name !== null && oneLine(blame.author_name) !== "") {
    parts.push(escapeInline(oneLine(blame.author_name)));
  }
  parts.push(inlineCode(oneLine(blame.commit_sha.slice(0, 7))));
  const d = isoDate(blame.author_time_ms);
  if (d !== undefined) parts.push(d.slice(0, 10));
  return `- Blame: ${parts.join(" · ")}`;
}

function renderFindingSection(
  row: LocatedFinding,
  safeUrl: (u: string) => string | undefined,
): string[] {
  const f = row.finding;
  const lines = [
    `### ${escapeInline(oneLine(f.title)) || "(untitled)"} · ${escapeInline(oneLine(f.service))} · ${escapeInline(oneLine(f.type))}`,
    `- Pattern: ${escapeInline(oneLine(f.pattern_name))} (${escapeInline(oneLine(f.pattern_category))})`,
    `- Match: ${inlineCode(oneLine(f.match_redacted))}`,
    `- Where: ${locationText(row, safeUrl)}`,
  ];
  if (f.blame !== null) lines.push(renderBlameLine(f.blame));
  lines.push(
    `- Fingerprint: ${inlineCode(oneLine(f.fingerprint))} — to mute it, add it to \`[security] allowlist_fingerprints\` in nimbus.toml`,
    "",
  );
  return lines;
}

function renderScanFooter(o: Omit<SecurityScanOutcome, "findings">): string[] {
  const foot: string[] = [];
  if (o.muted_count > 0) {
    foot.push(`- ${plural(o.muted_count, "finding", "findings")} allowlisted in nimbus.toml`);
  }
  for (const c of o.skipped_connectors) {
    foot.push(
      `- ${escapeInline(oneLine(c.service))} indexes metadata only, so its content was not scanned`,
    );
  }
  if (o.items_skipped_depth > 0) {
    foot.push(`- ${plural(o.items_skipped_depth, "item", "items")} skipped (metadata-only depth)`);
  }
  return foot.length > 0 ? ["---", "", ...foot, ""] : [];
}

/** What the line numbers mean, for the code findings shown; none when there are none. */
function lineNote(shown: readonly LocatedFinding[]): string | undefined {
  const code = shown.flatMap((s) => (s.location.kind === "code" ? [s.location] : []));
  if (code.length === 0) return undefined;
  return code.every((l) => l.exact === true)
    ? "_Lines are from the index, which may be older than the file on disk._"
    : "_“Near line” is where the indexed excerpt that holds the match begins; the secret is within its next few lines. The index may be older than the file on disk._";
}

export function renderScan(r: {
  scope: ScanScope;
  outcome: Omit<SecurityScanOutcome, "findings">;
  rows: readonly LocatedFinding[];
  now: number;
  safeUrl(u: string): string | undefined;
}): string {
  const o = r.outcome;
  const label = scopeLabel(r.scope);
  const iso = isoDate(o.scanned_at_ms);
  const when = iso === undefined ? "unknown time" : `${relative(o.scanned_at_ms, r.now)} (${iso})`;
  const out: string[] = [
    `# Secret scan — ${escapeInline(oneLine(label))}`,
    "",
    `- Scope: ${escapeInline(oneLine(label))}`,
    `- Scanned at: ${when}`,
    `- Items scanned: ${o.items_scanned}`,
    `- Findings: ${o.findings_count}`,
    `- Duration: ${(o.durationMs / 1000).toFixed(1)} s`,
  ];
  if (o.cancelled === true) out.push("- Result: partial — the scan was stopped before it finished");
  out.push(
    "",
    "From the local index, as of each source's last sync — not your working tree. Unsaved edits, files the index does not hold, and anything changed since the last sync are not reflected.",
    "",
    "Nimbus recorded this scan in its audit log.",
    "",
  );

  const rows = sortFindings(r.rows);
  const shown = rows.slice(0, SCAN_SHOWN_MAX);
  if (rows.length === 0) {
    const nothing = nothingIndexed(r.scope, o);
    const clean =
      nothing === undefined
        ? `No likely secrets in ${escapeInline(oneLine(label))}.`
        : escapeInline(oneLine(nothing));
    out.push(
      o.cancelled === true
        ? "The scan was stopped before it finished. No likely secrets in the items it checked."
        : clean,
      "",
    );
  } else {
    out.push(`## Findings (${rows.length})`, "");
    const note = lineNote(shown);
    if (note !== undefined) out.push(note, "");
    for (const row of shown) {
      out.push(...renderFindingSection(row, r.safeUrl));
    }
    if (rows.length > shown.length) {
      out.push(`${rows.length - shown.length} more not shown — scan a narrower source`, "");
    }
  }

  out.push(...renderScanFooter(o));
  return out.join("\n");
}
