// Finds a link or a pull-request reference at a cursor position. Pure: no
// editor, no Gateway. Whether a numeric reference can be resolved (a remote
// the extension recognises) is the caller's decision, not this file's.

export type ReferenceStyle = "hash" | "gh" | "bang";

export type Reference =
  | { readonly kind: "url"; readonly url: string }
  | {
      readonly kind: "number";
      readonly n: number;
      readonly repo?: string;
      readonly style: ReferenceStyle;
    };

export interface ReferenceContext {
  readonly languageId: string;
  readonly forge: "github" | "gitlab" | "other" | "none";
}

interface Found {
  readonly start: number;
  readonly end: number;
  readonly ref: Reference;
}

const COLOUR_LANGUAGES = new Set(["css", "scss", "less", "html", "svg"]);
const PROSE_LANGUAGES = new Set(["markdown", "plaintext", "git-commit", "scminput"]);
const COMMENT_START = /^\s*(?:\/\/|#|\*|--|<!--)/;
const URL_RUN = /https?:\/\/[^\s\]>"'`]+/g;
const HASH_NUM = /#(\d+)(?!\w)/g;
const BANG_NUM = /!(\d+)(?!\w)/g;
const REPO_CHAR = /[\w./-]/;
const BARE_HASH = /(?<![\w/.])#(\d+)(?!\w)/g;
const BARE_GH = /(?<!\w)GH-(\d+)(?!\w)/g;
const BARE_BANG = /(?<!\w)!(\d+)(?!\w)/g;

function parseNumber(digits: string | undefined): number | undefined {
  if (digits === undefined || !/^[1-9]\d{0,8}$/.test(digits)) return undefined;
  return Number(digits);
}

function count(s: string, ch: string): number {
  let c = 0;
  for (const x of s) if (x === ch) c += 1;
  return c;
}

/** Trailing punctuation and Markdown emphasis go; a ")" goes only when it has no "(" to close. */
function trimUrl(raw: string): string {
  let url = raw;
  for (;;) {
    const last = url.at(-1);
    if (last !== undefined && ".,;:?!*_~".includes(last)) {
      url = url.slice(0, -1);
    } else if (last === ")" && count(url, ")") > count(url, "(")) {
      url = url.slice(0, -1);
    } else {
      return url;
    }
  }
}

/** A repository path: its last segment has no ".", and no segment is only dots. */
function isRepoPath(repo: string): boolean {
  const parts = repo.split("/");
  return parts.every((p) => !/^\.+$/.test(p)) && !(parts.at(-1) ?? "").includes(".");
}

function isHexColour(digits: string): boolean {
  return [3, 4, 6, 8].includes(digits.length);
}

function allMatches(line: string, re: RegExp): RegExpExecArray[] {
  return [...line.matchAll(re)];
}

function findRepoPrefix(
  line: string,
  symIdx: number,
  multiSegment: boolean,
): { start: number; repo: string } | undefined {
  let start = symIdx;
  while (start > 0 && REPO_CHAR.test(line.charAt(start - 1))) start -= 1;
  if (start === symIdx) return undefined;
  const repo = line.slice(start, symIdx);
  const parts = repo.split("/");
  if (parts.length < 2) return undefined;
  if (!multiSegment && parts.length !== 2) return undefined;
  if (parts.some((p) => p.length === 0)) return undefined;
  if (!isRepoPath(repo)) return undefined;
  return { start, repo };
}

function pushNumberRef(
  found: Found[],
  start: number,
  end: number,
  digits: string | undefined,
  style: ReferenceStyle,
  repo?: string,
): void {
  const n = parseNumber(digits);
  if (n === undefined) return;
  const ref: Reference =
    repo === undefined ? { kind: "number", n, style } : { kind: "number", n, repo, style };
  found.push({ start, end, ref });
}

function scanUrls(line: string, found: Found[]): void {
  for (const m of allMatches(line, URL_RUN)) {
    const url = trimUrl(m[0]);
    if (url.length > "https://".length - 1) {
      found.push({ start: m.index, end: m.index + url.length, ref: { kind: "url", url } });
    }
  }
}

function scanHashRefs(line: string, colourLang: boolean, found: Found[]): void {
  for (const m of allMatches(line, HASH_NUM)) {
    const prefix = findRepoPrefix(line, m.index, false);
    if (prefix !== undefined) {
      pushNumberRef(found, prefix.start, m.index + m[0].length, m[1], "hash", prefix.repo);
    }
  }
  for (const m of allMatches(line, BARE_HASH)) {
    if (colourLang && isHexColour(m[1] ?? "")) continue;
    pushNumberRef(found, m.index, m.index + m[0].length, m[1], "hash");
  }
  for (const m of allMatches(line, BARE_GH)) {
    pushNumberRef(found, m.index, m.index + m[0].length, m[1], "gh");
  }
}

function scanBangRefs(line: string, found: Found[]): void {
  for (const m of allMatches(line, BANG_NUM)) {
    const prefix = findRepoPrefix(line, m.index, true);
    if (prefix !== undefined) {
      pushNumberRef(found, prefix.start, m.index + m[0].length, m[1], "bang", prefix.repo);
    }
  }
  for (const m of allMatches(line, BARE_BANG)) {
    pushNumberRef(found, m.index, m.index + m[0].length, m[1], "bang");
  }
}

function scan(line: string, ctx: ReferenceContext): Found[] {
  const found: Found[] = [];
  scanUrls(line, found);
  const hashOk = ctx.forge !== "gitlab";
  const bangOk =
    ctx.forge === "gitlab" && (PROSE_LANGUAGES.has(ctx.languageId) || COMMENT_START.test(line));
  if (hashOk) scanHashRefs(line, COLOUR_LANGUAGES.has(ctx.languageId), found);
  if (bangOk) scanBangRefs(line, found);
  return found;
}

/** The reference touching `character` on `line`; a URL wins over anything inside it. */
export function findReferenceAt(
  line: string,
  character: number,
  ctx: ReferenceContext,
): Reference | undefined {
  const hits = scan(line, ctx).filter((f) => f.start <= character && character <= f.end);
  return (hits.find((f) => f.ref.kind === "url") ?? hits[0])?.ref;
}

/** A single-line selection that is, as a whole, one reference. */
export function parseReferenceText(text: string, ctx: ReferenceContext): Reference | undefined {
  const t = text.trim();
  if (t === "" || /[\r\n]/.test(t)) return undefined;
  // A URL's own trailing punctuation was trimmed, so only its start must line up.
  const whole = scan(t, ctx).filter(
    (f) => f.start === 0 && (f.end === t.length || (f.ref.kind === "url" && !/\s/.test(t))),
  );
  return (whole.find((f) => f.ref.kind === "url") ?? whole[0])?.ref;
}
