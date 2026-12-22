import { asFiniteNumber, asNonEmptyString, asRecord } from "./sidebar/parse-helpers.js";

// Clamp a configured search limit to the Gateway's accepted 1..500 range,
// flooring fractional values and falling back to 50 for non-numeric/NaN input.
// settings.json is hand-editable and bypasses the settings UI's min/max.
export function clampSearchLimit(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 50;
  return Math.min(500, Math.max(1, Math.floor(raw)));
}

// Collapse all whitespace (incl. newlines/tabs) to single spaces and trim;
// optionally truncate to `max` chars with a trailing ellipsis. Keeps multi-line
// snippets and large selections on the single-line QuickPick surfaces.
export function normalizeInline(s: string, max?: number): string {
  const collapsed = s.replace(/\s+/g, " ").trim();
  if (max === undefined || collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max).trimEnd()}…`;
}

export interface RankedResult {
  name: string;
  service: string;
  itemType?: string;
  score: number;
  url?: string;
  snippet?: string;
  duplicateCount?: number;
  /** The index primary key; present only when the Gateway sent one. */
  id?: string;
  /** The snippet as sent, before `normalizeInline` collapsed its whitespace. */
  rawSnippet?: string;
  /** Last-modified time, epoch milliseconds. */
  modifiedAt?: number;
  /** Raw service names of the other locations, de-duplicated and non-empty. */
  duplicates?: readonly string[];
}

// Coerce one searchRanked row (typed by the client, parsed defensively like the
// Audit/Egress views). Requires a name; drops rows without one. itemType prefers
// the user-facing NimbusItem.itemType and falls back to the index's indexedType.
export function parseRankedItem(raw: unknown): RankedResult | undefined {
  const rec = asRecord(raw);
  if (rec === undefined) return undefined;
  const name = asNonEmptyString(rec["name"]);
  if (name === undefined) return undefined;
  const result: RankedResult = {
    name,
    service: asNonEmptyString(rec["service"]) ?? "",
    score: asFiniteNumber(rec["score"]) ?? 0,
  };
  const itemType = asNonEmptyString(rec["itemType"]) ?? asNonEmptyString(rec["indexedType"]);
  if (itemType !== undefined) result.itemType = itemType;
  const url = asNonEmptyString(rec["canonicalUrl"]) ?? asNonEmptyString(rec["url"]);
  if (url !== undefined) result.url = url;
  const snippet = asNonEmptyString(rec["semanticSnippet"]);
  const id = asNonEmptyString(rec["indexPrimaryKey"]);
  if (id !== undefined) result.id = id;
  if (snippet !== undefined) {
    result.rawSnippet = snippet;
    const normalized = normalizeInline(snippet);
    if (normalized.length > 0) result.snippet = normalized;
  }
  const duplicates = rec["duplicates"];
  if (Array.isArray(duplicates)) {
    // Contract confirmed (#19, Gateway v0.24.0): entries are SERVICE NAMES
    // ("github", "gitlab") — not canonical URLs and not index primary keys.
    // Both producers (the hybrid ranker and the local index) append the
    // `service` of each *additional* row that collides on canonical_url; the
    // primary item's own service is never appended. So self-inclusion does not
    // occur, and counting every non-empty entry already yields the number of
    // OTHER locations — the badge is exact, not advisory.
    //
    // The `d !== url` guard consequently never fires against a real payload (a
    // service name never equals a URL). It is kept as a cheap safety net should
    // the contract ever grow self-entries, and is covered by its own test.
    const names = [
      ...new Set(
        duplicates.filter((d): d is string => typeof d === "string" && d.length > 0 && d !== url),
      ),
    ];
    if (names.length > 0) {
      result.duplicates = names;
      result.duplicateCount = names.length;
    }
  }
  const modifiedAt = asFiniteNumber(rec["modifiedAt"]);
  if (modifiedAt !== undefined && modifiedAt >= 0) result.modifiedAt = modifiedAt;
  return result;
}

export interface ResultPick {
  pickKind: "result";
  label: string;
  description: string;
  detail: string;
  alwaysShow: true;
  url?: string;
  canOpen: boolean;
  /** Present only when the row has an index id, so it can be attached to Ask. */
  canAttach?: true;
  result: RankedResult;
  /** Set by `activation/search/run-query.ts` (it is handed the real `ThemeIcon`), never here. */
  buttons?: ReadonlyArray<{ iconPath: unknown; tooltip?: string }>;
}

export interface StatusPick {
  pickKind: "status";
  label: string;
  description: string;
  detail: string;
  alwaysShow: true;
  canOpen: false;
}

export interface HistoryPick {
  pickKind: "history";
  label: string;
  description: string;
  query: string;
  saved: boolean;
  alwaysShow: true;
  buttons?: ReadonlyArray<{ iconPath: unknown; tooltip?: string }>;
}

/** `kind: -1` is `QuickPickItemKind.Separator`. */
export interface SeparatorPick {
  pickKind: "separator";
  label: string;
  kind: -1;
}

export type SearchPick = ResultPick | StatusPick | HistoryPick | SeparatorPick;

// Build the QuickPick view-model for one result. alwaysShow keeps the Gateway
// ranking authoritative (VS Code cannot disable its own label filtering).
export function rankedResultToPick(r: RankedResult): ResultPick {
  const parts = [r.service, r.itemType].filter(
    (x): x is string => typeof x === "string" && x.length > 0,
  );
  parts.push(`score ${r.score.toFixed(2)}`);
  if (r.duplicateCount !== undefined && r.duplicateCount > 0) {
    const n = r.duplicateCount;
    parts.push(`(+${n} duplicate${n === 1 ? "" : "s"})`);
  }
  const canOpen = r.url !== undefined && r.url.length > 0;
  const pick: ResultPick = {
    pickKind: "result",
    label: r.name,
    description: parts.join(" · "),
    detail: r.snippet ?? r.url ?? "No source URL available",
    alwaysShow: true,
    canOpen,
    result: r,
  };
  if (r.url !== undefined) pick.url = r.url;
  if (r.id !== undefined) pick.canAttach = true;
  return pick;
}

// Map rows to picks, dropping malformed rows and any the optional `exclude`
// predicate rejects (used by Find related to drop the item itself). Order preserved.
export function buildPicks(
  rawRows: unknown[],
  exclude?: (r: RankedResult) => boolean,
): ResultPick[] {
  const picks: ResultPick[] = [];
  for (const raw of rawRows) {
    const r = parseRankedItem(raw);
    if (r === undefined) continue;
    if (exclude?.(r)) continue;
    picks.push(rankedResultToPick(r));
  }
  return picks;
}

// A trimmed, case-insensitive name-equality predicate. Deliberately no
// delimiter/quote stripping — that normalization is unpredictable and risks
// excluding legitimately distinct items. Used by Find related.
export function sameName(query: string): (r: RankedResult) => boolean {
  const q = query.trim().toLowerCase();
  return (r) => r.name.trim().toLowerCase() === q;
}

// A non-selectable status row shown instead of a blank list (e.g. "No results").
export function statusPick(label: string): StatusPick {
  return {
    pickKind: "status",
    label,
    description: "",
    detail: "",
    alwaysShow: true,
    canOpen: false,
  };
}
