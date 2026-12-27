// Shared Markdown helpers for the documents the extension builds from text it
// does not control. Pure: no `vscode`.

/**
 * `text` with every run of control and format characters (a bidi override among them) as one space,
 * so it reads as it is. Tabs stay, and every kind of line break stays as `\n`.
 */
export function stripControls(text: string): string {
  return text
    .replace(/\r\n|[\r\u2028\u2029]/g, "\n")
    .replace(/(?:(?![\t\n])[\p{Cc}\p{Cf}])+/gu, " ");
}

/** Third-party text as a code block: stripped, in a fence that no backtick run inside it closes. */
export function fenced(text: string, lang = ""): string {
  const body = stripControls(text);
  const fence = fenceFor(body);
  return `${fence}${lang}\n${body}\n${fence}`;
}

/** A backtick fence one longer than the longest run in any of `texts`, at least three. */
export function fenceFor(...texts: string[]): string {
  let longest = 0;
  for (const run of texts.join("\n").match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return "`".repeat(Math.max(3, longest + 1));
}

/**
 * An inline code span whose delimiter is one backtick longer than the longest
 * run in `text`, padded with a space when `text` starts or ends with a backtick.
 */
export function inlineCode(raw: string): string {
  const text = stripControls(raw);
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const delim = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${delim}${pad}${text}${pad}${delim}`;
}

/**
 * Text safe to put outside a fence, on one line: whitespace runs collapse to one
 * space, control and format characters go, every inline Markdown special is backslash-escaped,
 * and so is a leading list marker (`-`, `+`, `N.`, `N)`). An underscore between two letters or
 * digits is not special (`git_commit`), and stays readable in a tab that shows the source.
 */
export function escapeInline(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .trim()
    .replace(/[\\`*[\]<>!#|]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, String.raw`\$&`)
    .replace(/^[-+]/, String.raw`\$&`)
    .replace(/^(\d+)([.)])/, String.raw`$1\$2`);
}

/**
 * Markdown for VS Code's preview, which would load a remote image and render HTML: a report quotes
 * text the extension does not control, and showing it must contact nobody. An invisible word joiner
 * after `!` and `<` stops both, inside a code span as well as outside it. The preview draws no
 * control character, so they are stripped here too, whatever the renderer left in.
 */
export function previewSafe(markdown: string): string {
  return stripControls(markdown).replace(/!(?=\[)|<(?=[a-z/!?])/gi, "$&\u2060");
}

/** `text` on one line: every run of control, format and line/paragraph-separator characters becomes one space. */
export function oneLine(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").trim();
}

/**
 * At most the first `max` UTF-16 code units of `text`, and whether anything was
 * cut. A cut never splits a surrogate pair: it backs off one unit instead.
 */
export function clampText(text: string, max: number): { text: string; clamped: boolean } {
  if (text.length <= max) return { text, clamped: false };
  const last = text.codePointAt(max - 1);
  const isHighSurrogate =
    last !== undefined && (last > 0xffff || (last >= 0xd800 && last <= 0xdbff));
  const end = isHighSurrogate ? max - 1 : max;
  return { text: text.slice(0, end), clamped: true };
}

/**
 * `[text](href)` with every `(` and `)` in the accepted href written `%28` /
 * `%29` (a lone `)` closes the link early, an unbalanced `(` leaves it open);
 * `text` alone when `url` is null or `safeUrl` rejects it.
 */
export function mdLink(
  text: string,
  url: string | null,
  safeUrl: (u: string) => string | undefined,
): string {
  const safe = url === null ? undefined : safeUrl(url);
  return safe === undefined
    ? text
    : `[${text}](${safe.replaceAll("(", "%28").replaceAll(")", "%29")})`;
}

/**
 * Gateway prose on one line: `oneLine`, clamped to `max`, then escaped, with `…`
 * when cut. Clamping before escaping keeps a cut from splitting an escape pair.
 */
export function proseLine(s: string, max: number): string {
  const { text, clamped } = clampText(oneLine(s), max);
  return `${escapeInline(text)}${clamped ? "…" : ""}`;
}

/** `oneLine(s)` clamped to `max`, with `…` when cut; no escaping. */
export function plainLine(s: string, max: number): string {
  const { text, clamped } = clampText(oneLine(s), max);
  return `${text}${clamped ? "…" : ""}`;
}

/**
 * Plain text for a label that renders `$(name)` as a codicon (a Quick Pick item,
 * the status bar): every `$(` written `\$(`, so Gateway text cannot draw an icon.
 */
export function noCodicons(text: string): string {
  return text.replaceAll("$(", String.raw`\$(`);
}

/** `stripControls(text)`, split into its lines. */
export function splitStrippedLines(text: string): string[] {
  return stripControls(text).split("\n");
}

/**
 * Multi-line third-party text for a code fence: `splitStrippedLines`, no
 * Markdown escaping, cut on a line boundary at `max` characters with a last line
 * `… (cut)`, joined with `\n`.
 */
export function stripLineControls(text: string, max: number): string {
  const out: string[] = [];
  let used = 0;
  for (const line of splitStrippedLines(text)) {
    if (used + line.length > max) {
      // A first line that alone exceeds the cap is cut mid-line; otherwise stop at the boundary.
      if (out.length === 0) out.push(clampText(line, max).text);
      out.push("… (cut)");
      return out.join("\n");
    }
    out.push(line);
    used += line.length + 1;
  }
  return out.join("\n");
}

/** A Gateway string as part of a tab title: one line, `#`, `?`, `/` and `\` removed (they cut a URI), at most 40 characters. */
export function safeTitlePart(s: string): string {
  return clampText(oneLine(s).replace(/[#?/\\]/g, ""), 40).text.trim();
}
