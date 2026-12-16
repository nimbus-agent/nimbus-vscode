/**
 * Filter tokens for the Search Quick Pick (`service:github since:7d`).
 * Pure: no `vscode`, no clock of its own (`now` is injected). Dates are local time.
 */

export type Since =
  | { kind: "duration"; amount: number; unit: "h" | "d" | "w" | "m"; ms: number }
  | { kind: "date"; text: string; ms: number };

export interface ParsedQuery {
  name: string;
  service?: string;
  itemType?: string;
  since?: Since;
  until?: { text: string; ms: number };
  errors: string[];
}

type TokenKey = "service" | "type" | "since" | "until";

const KEY_ALIASES: Readonly<Record<string, TokenKey>> = {
  service: "service",
  s: "service",
  type: "type",
  t: "type",
  since: "since",
  until: "until",
};

const UNIT_MS = { h: 36e5, d: 864e5, w: 6048e5, m: 2592e6 } as const;
const UNIT_NAME = { h: "hour", d: "day", w: "week", m: "month" } as const;

interface Segment {
  raw: string;
  key?: TokenKey;
  value?: string;
}

function readTokenKey(text: string, start: number): { key: TokenKey; colon: number } | undefined {
  const colon = text.indexOf(":", start);
  if (colon <= start) return undefined;
  const word = text.slice(start, colon);
  if (/\s/.test(word)) return undefined;
  const w = word.toLowerCase();
  const key = Object.hasOwn(KEY_ALIASES, w) ? KEY_ALIASES[w] : undefined;
  return key === undefined ? undefined : { key, colon };
}

function readTokenValue(text: string, start: number): { value: string; next: number } {
  if (text.charAt(start) === '"') {
    const close = text.indexOf('"', start + 1);
    if (close === -1) return { value: text.slice(start + 1), next: text.length };
    return { value: text.slice(start + 1, close), next: close + 1 };
  }
  let i = start;
  while (i < text.length && !/\s/.test(text.charAt(i))) i++;
  return { value: text.slice(start, i), next: i };
}

function tokenize(text: string): Segment[] {
  const out: Segment[] = [];
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text.charAt(i))) {
      i++;
      continue;
    }
    const start = i;
    const foundKey = readTokenKey(text, i);
    if (foundKey === undefined) {
      while (i < text.length && !/\s/.test(text.charAt(i))) i++;
      out.push({ raw: text.slice(start, i) });
      continue;
    }
    const { value, next } = readTokenValue(text, foundKey.colon + 1);
    i = next;
    out.push({ raw: text.slice(start, i), key: foundKey.key, value });
  }
  return out;
}

function parseLocalDate(text: string, endOfDay: boolean): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return undefined;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const date = endOfDay ? new Date(y, mo - 1, d, 23, 59, 59, 999) : new Date(y, mo - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) {
    return undefined;
  }
  const ms = date.getTime();
  return Number.isSafeInteger(ms) && ms >= 0 ? ms : undefined;
}

function parseSince(value: string, now: number): Since | undefined {
  const dur = /^(\d+)([hdwm])$/i.exec(value);
  if (dur) {
    const amount = Number(dur[1]);
    const unit = (dur[2] ?? "").toLowerCase() as "h" | "d" | "w" | "m";
    if (!Number.isSafeInteger(amount) || amount < 1) return undefined;
    const ms = now - amount * UNIT_MS[unit];
    if (!Number.isSafeInteger(ms) || ms < 0) return undefined;
    return { kind: "duration", amount, unit, ms };
  }
  const ms = parseLocalDate(value, false);
  return ms === undefined ? undefined : { kind: "date", text: value, ms };
}

function applySegment(
  seg: Segment,
  now: number,
  result: ParsedQuery,
  names: string[],
  errors: string[],
): void {
  if (seg.key === undefined) {
    names.push(seg.raw);
    return;
  }
  const value = seg.value ?? "";
  if (value === "") return;
  switch (seg.key) {
    case "service":
      result.service = value;
      return;
    case "type":
      result.itemType = value;
      return;
    case "since": {
      const since = parseSince(value, now);
      if (since) {
        result.since = since;
      } else {
        delete result.since;
        errors.push(`since: "${value}" is not a duration or date`);
      }
      return;
    }
    case "until": {
      const ms = parseLocalDate(value, true);
      if (ms !== undefined) {
        result.until = { text: value, ms };
      } else {
        delete result.until;
        errors.push(`until: "${value}" is not a date (YYYY-MM-DD)`);
      }
      return;
    }
  }
}

export function parseSearchQuery(text: string, now: number): ParsedQuery {
  const names: string[] = [];
  const errors: string[] = [];
  const result: ParsedQuery = { name: "", errors };
  for (const seg of tokenize(text)) {
    applySegment(seg, now, result, names, errors);
  }
  if (result.since && result.until && result.until.ms < result.since.ms) {
    delete result.since;
    delete result.until;
    errors.push("until: is before since:, so both were ignored");
  }
  result.name = names.join(" ");
  return result;
}

export function toSearchParams(p: ParsedQuery): {
  name?: string;
  service?: string;
  itemType?: string;
  sinceMs?: number;
  untilMs?: number;
} {
  const out: {
    name?: string;
    service?: string;
    itemType?: string;
    sinceMs?: number;
    untilMs?: number;
  } = {};
  if (p.name !== "") out.name = p.name;
  if (p.service !== undefined) out.service = p.service;
  if (p.itemType !== undefined) out.itemType = p.itemType;
  if (p.since) out.sinceMs = Math.round(p.since.ms);
  if (p.until) out.untilMs = Math.round(p.until.ms);
  return out;
}

export function describeFilters(p: ParsedQuery): string {
  const parts: string[] = [];
  if (p.service !== undefined) parts.push(`service ${p.service}`);
  if (p.itemType !== undefined) parts.push(`type ${p.itemType}`);
  if (p.since) {
    if (p.since.kind === "date") parts.push(`since ${p.since.text}`);
    else {
      const unit = UNIT_NAME[p.since.unit];
      parts.push(`last ${p.since.amount} ${unit}${p.since.amount === 1 ? "" : "s"}`);
    }
  }
  if (p.until) parts.push(`until ${p.until.text}`);
  return parts.join(" · ");
}

export function withToken(text: string, key: TokenKey, value: string | undefined): string {
  const kept = tokenize(text)
    .filter((s) => s.key !== key)
    .map((s) => s.raw);
  if (value !== undefined) {
    const clean = value.replaceAll('"', "").trim();
    if (clean !== "") kept.push(/\s/.test(clean) ? `${key}:"${clean}"` : `${key}:${clean}`);
  }
  return kept.join(" ");
}
