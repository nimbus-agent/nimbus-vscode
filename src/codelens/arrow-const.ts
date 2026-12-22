/**
 * Whether a variable's declaration is a function: `const f = () => {}`,
 * `const f = async function () {}` and their kin. TypeScript's symbol provider
 * reports these as Variable/Constant, so the lens would otherwise skip them.
 * Pure: the adapter (real-code-lens.ts) hands in the symbol's exact text.
 *
 * A heuristic scan, not a parser: it finds the initialiser's `=` and judges only
 * what starts right after it. Every scan stops at SCAN_CAP characters, and any
 * text it cannot follow — an unterminated string or comment, unbalanced
 * brackets — is "not a function", never an error.
 */

export const SCAN_CAP = 2000;

const IDENT_START = /[A-Za-z_$]/;
const IDENT_PART = /[A-Za-z0-9_$]/;
const OPEN = "([{<";
const CLOSE = ")]}>";

function isIdentStart(c: string | undefined): boolean {
  return c !== undefined && IDENT_START.test(c);
}

function isIdentPart(c: string | undefined): boolean {
  return c !== undefined && IDENT_PART.test(c);
}

/** The end of a comment starting at `i`, `i` if none starts there, or -1 when unterminated. */
function skipComment(s: string, i: number): number {
  if (s[i] !== "/") return i;
  if (s[i + 1] === "/") {
    const nl = s.indexOf("\n", i + 2);
    return nl < 0 ? s.length : nl + 1;
  }
  if (s[i + 1] === "*") {
    const end = s.indexOf("*/", i + 2);
    return end < 0 ? -1 : end + 2;
  }
  return i;
}

/** Past whitespace and comments from `i`; -1 for an unterminated comment. */
function skipTrivia(s: string, i: number): number {
  let at = i;
  while (at < s.length) {
    if (/\s/.test(s[at] ?? "")) {
      at++;
      continue;
    }
    const next = skipComment(s, at);
    if (next < 0) return -1;
    if (next === at) return at;
    at = next;
  }
  return at;
}

/** +1 for a character in `open`, -1 for one in `close`, else 0. */
function depthChange(c: string, open: string, close: string): number {
  if (open.includes(c)) return 1;
  return close.includes(c) ? -1 : 0;
}

/** The index just past a string or template literal opening at `i`; -1 when unterminated. */
function skipString(s: string, i: number): number {
  const quote = s[i];
  let at = i + 1;
  let braces = 0; // above 0 only inside a template's `${…}`
  while (at < s.length) {
    const c = s[at] ?? "";
    if (c === "\\") {
      at += 2;
      continue;
    }
    if (braces > 0) {
      braces += depthChange(c, "{", "}");
      at++;
      continue;
    }
    if (quote === "`" && c === "$" && s[at + 1] === "{") {
      braces = 1;
      at += 2;
      continue;
    }
    if (c === quote) return at + 1;
    if (quote !== "`" && c === "\n") return -1;
    at++;
  }
  return -1;
}

function isQuote(c: string | undefined): boolean {
  return c === "'" || c === '"' || c === "`";
}

function wordAt(s: string, i: number): string {
  if (!isIdentStart(s[i]) || isIdentPart(s[i - 1])) return "";
  let end = i + 1;
  while (isIdentPart(s[end])) end++;
  return s.slice(i, end);
}

/** Past a comment or string opening at `i`; `i` when neither does, -1 when unterminated. */
function skipOpaque(s: string, i: number): number {
  return isQuote(s[i]) ? skipString(s, i) : skipComment(s, i);
}

/**
 * Walks the code from `from`, stepping over comments and strings. `visit` sees
 * each remaining character and answers where to go on, or with what was found.
 */
function scanCode<T extends number | boolean>(
  s: string,
  from: number,
  visit: (c: string, at: number) => number | { found: T },
): T | "end" | "unterminated" {
  let at = from;
  while (at < s.length) {
    const past = skipOpaque(s, at);
    if (past < 0) return "unterminated";
    if (past !== at) {
      at = past;
      continue;
    }
    const next = visit(s[at] ?? "", at);
    if (typeof next !== "number") return next.found;
    at = next;
  }
  return "end";
}

/** Past an operator that holds a `=` or `>` without assigning; `i` when none is there. */
function skipComparison(s: string, i: number): number {
  const c = s[i];
  const next = s[i + 1];
  if (c === "=" && next === ">") return i + 2; // an arrow in a type annotation
  if ((c === "=" || c === "!") && next === "=") return i + (s[i + 2] === "=" ? 3 : 2); // == === != !==
  if ((c === "<" || c === ">") && next === "=") return i + 2; // <= >=
  return i;
}

/** The initialiser's `=` at bracket depth 0, or -1 when there is none to find. */
function findInitializer(s: string): number {
  let depth = 0;
  const found = scanCode<number>(s, 0, (c, i) => {
    const past = skipComparison(s, i);
    if (past !== i) return past;
    depth += depthChange(c, OPEN, CLOSE);
    if (depth < 0) return { found: -1 };
    if (depth === 0 && c === "=") return { found: i };
    if (depth === 0 && (c === ";" || c === ",")) return { found: -1 };
    return i + 1;
  });
  return typeof found === "number" ? found : -1;
}

/**
 * Past a type-parameter list opening at `i` (`<T,>`, `<T extends () => void>`);
 * -1 when it does not close. `jsxSafe` says whether it holds a top-level `,` or
 * `extends` — the forms TSX accepts, and what tells it from a JSX element.
 */
function skipTypeParameters(s: string, i: number): { end: number; jsxSafe: boolean } {
  let depth = 0;
  let jsxSafe = false;
  const end = scanCode<number>(s, i, (c, at) => {
    if (c === "=" && s[at + 1] === ">") return at + 2;
    const change = depthChange(c, OPEN, CLOSE);
    depth += change;
    if (change < 0 && depth <= 0) return { found: depth === 0 ? at + 1 : -1 };
    if (change === 0 && depth === 1 && (c === "," || wordAt(s, at) === "extends")) jsxSafe = true;
    return at + 1;
  });
  return { end: typeof end === "number" ? end : -1, jsxSafe };
}

/** Past the bracket group (`()`, `[]`, `{}`) opening at `i`; -1 when it does not close. */
function skipGroup(s: string, i: number): number {
  let depth = 0;
  const end = scanCode<number>(s, i, (c, at) => {
    const change = depthChange(c, "([{", ")]}");
    depth += change;
    if (change < 0 && depth <= 0) return { found: depth === 0 ? at + 1 : -1 };
    return at + 1;
  });
  return typeof end === "number" ? end : -1;
}

/** From a return type's start: true at the first `=>` at depth 0, false at `;`, `,` or the end. */
function returnTypeReachesArrow(s: string, i: number): boolean {
  let depth = 0;
  const reached = scanCode<boolean>(s, i, (c, at) => {
    if (c === "=" && s[at + 1] === ">") return depth === 0 ? { found: true } : at + 2;
    depth += depthChange(c, OPEN, CLOSE);
    if (depth < 0 || (depth === 0 && (c === ";" || c === ","))) return { found: false };
    return at + 1;
  });
  return reached === true;
}

function arrowAt(s: string, i: number): boolean {
  return i >= 0 && s[i] === "=" && s[i + 1] === ">";
}

/** The initialiser starting at `i`: is it a function expression or an arrow function? */
function headIsFunction(s: string, start: number, jsx: boolean): boolean {
  let i = skipTrivia(s, start);
  if (i < 0) return false;
  if (wordAt(s, i) === "async") {
    const after = skipTrivia(s, i + "async".length);
    if (after < 0) return false;
    if (arrowAt(s, after)) return true; // `async => …`: a parameter called async
    i = after;
  }
  const word = wordAt(s, i);
  if (word === "function") return true;
  if (word !== "") return arrowAt(s, skipTrivia(s, i + word.length));
  return signatureReachesArrow(s, i, jsx);
}

/** A `(…) =>` head at `i`, with or without type parameters and a return type. */
function signatureReachesArrow(s: string, start: number, jsx: boolean): boolean {
  let i = start;
  if (s[i] === "<") {
    const params = skipTypeParameters(s, i);
    if (params.end < 0 || (jsx && !params.jsxSafe)) return false;
    i = skipTrivia(s, params.end);
    if (i < 0) return false;
  }
  if (s[i] !== "(") return false;
  const close = skipGroup(s, i);
  if (close < 0) return false;
  const after = skipTrivia(s, close);
  if (after < 0) return false;
  if (arrowAt(s, after)) return true;
  if (s[after] === ":") return returnTypeReachesArrow(s, after + 1);
  return false;
}

/**
 * `text` is a Variable/Constant symbol's exact text (`f = () => 1`, or a whole
 * `export const f = …` statement). True when its initialiser starts as a
 * function. `jsx` (a .jsx/.tsx document) accepts a type-parameter list only in
 * the forms TSX allows (`<T,>`, `<T extends X>`), so a JSX element is not one.
 */
export function startsAsFunction(text: string, opts: { jsx: boolean }): boolean {
  const s = text.slice(0, SCAN_CAP);
  const eq = findInitializer(s);
  return eq >= 0 && headIsFunction(s, eq + 1, opts.jsx);
}

/**
 * `before` is the text just before a symbol's start. True when that symbol is
 * a binding element of a destructuring declaration (`const { a = () => {} } = o`):
 * after the last `const`/`let`/`var`, an unclosed `{` or `[` — unless a `;` at
 * depth 0 ended that declaration first.
 *
 * Only the text after that keyword is scanned: earlier code can hold an
 * apostrophe in JSX text or a quote in a regex, which this scanner would read
 * as an unterminated string. Anything it cannot follow after the keyword is
 * "not a binding element" — a stray lens is cheaper than a missing one.
 */
export function insideBindingPattern(before: string): boolean {
  const capped = before.slice(-SCAN_CAP);
  let from = -1;
  for (const m of capped.matchAll(/\b(?:const|let|var)\b/g)) from = m.index + m[0].length;
  if (from < 0) return false;
  const s = capped.slice(from);
  const open: string[] = [];
  const stopped = scanCode<boolean>(s, 0, (c, i) => {
    if (c === "{" || c === "[" || c === "(") open.push(c);
    else if (c === "}" || c === "]" || c === ")") open.pop();
    else if (c === ";" && open.length === 0) return { found: false };
    return i + 1;
  });
  return stopped === "end" && open.some((b) => b === "{" || b === "[");
}

/** The initialiser's `=` in a symbol's own text (capped), or -1. */
export function initializerOffset(text: string): number {
  return findInitializer(text.slice(0, SCAN_CAP));
}
