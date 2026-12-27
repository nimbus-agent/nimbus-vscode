// Shared Markdown helpers for the documents the extension builds from text it
// does not control. Pure: no `vscode`.

/** A backtick fence one longer than the longest run in `text`, at least three. */
export function fenceFor(text: string): string {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return "`".repeat(Math.max(3, longest + 1));
}

/**
 * An inline code span whose delimiter is one backtick longer than the longest
 * run in `text`, padded with a space when `text` starts or ends with a backtick.
 */
export function inlineCode(text: string): string {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const delim = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${delim}${pad}${text}${pad}${delim}`;
}

/**
 * Text safe to put outside a fence, on one line: whitespace runs collapse to one
 * space, C0/C1 controls go, every inline Markdown special is backslash-escaped,
 * and so is a leading list marker (`-`, `+`, `N.`, `N)`). An underscore between two letters or
 * digits is not special (`git_commit`), and stays readable in a tab that shows the source; so does
 * the `~` of a home path (`~/x`).
 * A bare address keeps its `#`, `_` and `*`, or the link would hold the backslashes. What the
 * renderer does not link is no address here either (`www.**x**`): there they would start emphasis.
 */
export function escapeInline(text: string): string {
  return (
    text
      .replace(/\s+/g, " ")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping controls is the point
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
      .trim()
      .replace(/[\\`*[\]<>!#|]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, String.raw`\$&`)
      .replace(/(?<=\S)~|~(?!\/)/g, String.raw`\$&`)
      .replace(/^[-+]/, String.raw`\$&`)
      .replace(/^(\d+)([.)])/, String.raw`$1\$2`)
      .replace(/(?:(?:https?|ftp):\/\/|(?<![^\s*_~(])www\.)[a-zA-Z\d-][^\s<]*/g, (url) =>
        url.replace(/\\([#_*~])/g, "$1"),
      )
      // A bare address takes the backslash before `<` into itself; the word joiner still holds.
      .replaceAll("<", "<\u2060")
  );
}

/**
 * Markdown for VS Code's preview, which would load a remote image and render HTML: a report quotes
 * text the extension does not control, and showing it must contact nobody. An invisible word joiner
 * after `!` and `<` stops both, inside a code span as well as outside it.
 */
export function previewSafe(markdown: string): string {
  return markdown.replace(/!(?=\[)|<(?=[a-z/!?])/gi, "$&\u2060");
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
 * `text` alone when `url` is missing or `safeUrl` rejects it.
 */
export function mdLink(
  text: string,
  url: string | null | undefined,
  safeUrl: (u: string) => string | undefined,
): string {
  const safe = url === null || url === undefined ? undefined : safeUrl(url);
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

/** `text` split on every line-break kind, each line with control, format and separator runs turned into one space. */
export function splitStrippedLines(text: string): string[] {
  return text
    .split(/\r\n|\r|\n|\u2028|\u2029/)
    .map((l) => l.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " "));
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
