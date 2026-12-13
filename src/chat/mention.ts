/** Pure `@` mention trigger and file ranking. No `vscode`, no Node APIs: shared with the webview bundle. */

export const MENTION_FILE_LIMIT = 8;
export const MENTION_INDEX_LIMIT = 5;
export const MENTION_INDEX_MIN_QUERY = 2;
export const MENTION_QUERY_MAX = 200;
export const MENTION_KEY_RE = /^m\d+:\d+$/;

const WHITESPACE = /\s/;

/**
 * The mention being typed at `caret`: scans back over non-whitespace to an `@`
 * that must sit at index 0 or after whitespace. `start` is the index of the `@`.
 */
export function findMentionQuery(
  text: string,
  caret: number,
): { start: number; query: string } | undefined {
  if (caret < 0 || caret > text.length) return undefined;
  let i = caret;
  while (i > 0 && !WHITESPACE.test(text.charAt(i - 1))) i--;
  if (text.charAt(i) !== "@" || i >= caret) return undefined;
  return { start: i, query: text.slice(i + 1, caret) };
}

/**
 * Rank workspace-relative paths for a query: basename prefix, then basename
 * substring, then path substring (case-insensitive); ties go to the shorter
 * path, then walk order. An empty query keeps walk order, active path first.
 */
export function rankFileCandidates(
  paths: readonly string[],
  query: string,
  limit: number,
  activePath?: string,
): string[] {
  const q = query.toLowerCase();
  if (q === "") {
    const rest = paths.filter((p) => p !== activePath);
    const head = activePath !== undefined && paths.includes(activePath) ? [activePath] : [];
    return [...head, ...rest].slice(0, limit);
  }
  const scored: { path: string; tier: number; index: number }[] = [];
  paths.forEach((path, index) => {
    const lower = path.toLowerCase();
    const base = lower.slice(lower.lastIndexOf("/") + 1);
    let tier: number;
    if (base.startsWith(q)) tier = 0;
    else if (base.includes(q)) tier = 1;
    else if (lower.includes(q)) tier = 2;
    else return;
    scored.push({ path, tier, index });
  });
  scored.sort((a, b) => a.tier - b.tier || a.path.length - b.path.length || a.index - b.index);
  return scored.slice(0, limit).map((s) => s.path);
}
