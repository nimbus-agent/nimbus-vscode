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

/** The index just past a string or template literal opening at `i`; -1 when unterminated. */
function skipString(s: string, i: number): number {
  const quote = s[i];
  let at = i + 1;
  let braces = 0;
  while (at < s.length) {
    const c = s[at];
    if (c === "\\") {
      at += 2;
      continue;
    }
    if (quote === "`") {
      if (braces === 0 && c === "$" && s[at + 1] === "{") {
        braces = 1;
        at += 2;
        continue;
      }
      if (braces > 0) {
        if (c === "{") braces++;
        else if (c === "}") braces--;
        at++;
        continue;
      }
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

/** The initialiser's `=` at bracket depth 0, or -1 when there is none to find. */
function findInitializer(s: string): number {
  let depth = 0;
  let i = 0;
  while (i < s.length) {
    const c = s[i] ?? "";
    const next = s[i + 1];
    if (c === "/" && (next === "/" || next === "*")) {
      i = skipComment(s, i);
      if (i < 0) return -1;
      continue;
    }
    if (isQuote(c)) {
      i = skipString(s, i);
      if (i < 0) return -1;
      continue;
    }
    if (c === "=" && next === ">") {
      i += 2; // an arrow in a type annotation
      continue;
    }
    if ((c === "=" || c === "!") && next === "=") {
      i += s[i + 2] === "=" ? 3 : 2; // == === != !==
      continue;
    }
    if ((c === "<" || c === ">") && next === "=") {
      i += 2; // <= >=
      continue;
    }
    if (OPEN.includes(c)) depth++;
    else if (CLOSE.includes(c)) {
      depth--;
      if (depth < 0) return -1;
    } else if (depth === 0) {
      if (c === "=") return i;
      if (c === ";" || c === ",") return -1;
    }
    i++;
  }
  return -1;
}

/**
 * Past a type-parameter list opening at `i` (`<T,>`, `<T extends () => void>`);
 * -1 when it does not close. `jsxSafe` says whether it holds a top-level `,` or
 * `extends` — the forms TSX accepts, and what tells it from a JSX element.
 */
function skipTypeParameters(s: string, i: number): { end: number; jsxSafe: boolean } {
  let depth = 0;
  let jsxSafe = false;
  let at = i;
  while (at < s.length) {
    const c = s[at] ?? "";
    if (c === "/" && (s[at + 1] === "/" || s[at + 1] === "*")) {
      at = skipComment(s, at);
      if (at < 0) return { end: -1, jsxSafe };
      continue;
    }
    if (isQuote(c)) {
      at = skipString(s, at);
      if (at < 0) return { end: -1, jsxSafe };
      continue;
    }
    if (c === "=" && s[at + 1] === ">") {
      at += 2;
      continue;
    }
    if (OPEN.includes(c)) depth++;
    else if (CLOSE.includes(c)) {
      depth--;
      if (depth === 0) return { end: at + 1, jsxSafe };
      if (depth < 0) return { end: -1, jsxSafe };
    } else if (depth === 1) {
      if (c === ",") jsxSafe = true;
      else if (wordAt(s, at) === "extends") jsxSafe = true;
    }
    at++;
  }
  return { end: -1, jsxSafe };
}

/** Past the bracket group (`()`, `[]`, `{}`) opening at `i`; -1 when it does not close. */
function skipGroup(s: string, i: number): number {
  let depth = 0;
  let at = i;
  while (at < s.length) {
    const c = s[at] ?? "";
    if (c === "/" && (s[at + 1] === "/" || s[at + 1] === "*")) {
      at = skipComment(s, at);
      if (at < 0) return -1;
      continue;
    }
    if (isQuote(c)) {
      at = skipString(s, at);
      if (at < 0) return -1;
      continue;
    }
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) {
      depth--;
      if (depth === 0) return at + 1;
      if (depth < 0) return -1;
    }
    at++;
  }
  return -1;
}

/** From a return type's start: true at the first `=>` at depth 0, false at `;`, `,` or the end. */
function returnTypeReachesArrow(s: string, i: number): boolean {
  let depth = 0;
  let at = i;
  while (at < s.length) {
    const c = s[at] ?? "";
    if (c === "/" && (s[at + 1] === "/" || s[at + 1] === "*")) {
      at = skipComment(s, at);
      if (at < 0) return false;
      continue;
    }
    if (isQuote(c)) {
      at = skipString(s, at);
      if (at < 0) return false;
      continue;
    }
    if (c === "=" && s[at + 1] === ">") {
      if (depth === 0) return true;
      at += 2;
      continue;
    }
    if (OPEN.includes(c)) depth++;
    else if (CLOSE.includes(c)) {
      depth--;
      if (depth < 0) return false;
    } else if (depth === 0 && (c === ";" || c === ",")) return false;
    at++;
  }
  return false;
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
  let i = 0;
  while (i < s.length) {
    const c = s[i] ?? "";
    if (c === "/" && (s[i + 1] === "/" || s[i + 1] === "*")) {
      i = skipComment(s, i);
      if (i < 0) return false;
      continue;
    }
    if (isQuote(c)) {
      i = skipString(s, i);
      if (i < 0) return false;
      continue;
    }
    if (c === "{" || c === "[" || c === "(") open.push(c);
    else if (c === "}" || c === "]" || c === ")") open.pop();
    else if (c === ";" && open.length === 0) return false;
    i++;
  }
  return open.some((b) => b === "{" || b === "[");
}

/** The initialiser's `=` in a symbol's own text (capped), or -1. */
export function initializerOffset(text: string): number {
  return findInitializer(text.slice(0, SCAN_CAP));
}

/**
 * The `:` before an object member's value (`a: …`, `'a-b': …`, `[k]: …`) at
 * depth 0 in its own text (capped); -1 when there is none, or when a `(`, `=`,
 * `{`, `,` or `;` comes first — a getter (`get x(): T {}`) or a method is not
 * a member with a value.
 */
export function propertyColonOffset(text: string): number {
  const s = text.slice(0, SCAN_CAP);
  let i = 0;
  while (i < s.length) {
    const c = s[i] ?? "";
    if (c === "/" && (s[i + 1] === "/" || s[i + 1] === "*")) {
      i = skipComment(s, i);
      if (i < 0) return -1;
      continue;
    }
    if (isQuote(c) || c === "[") {
      i = c === "[" ? skipGroup(s, i) : skipString(s, i);
      if (i < 0) return -1;
      continue;
    }
    if (c === ":") return i;
    if ("(={,;".includes(c)) return -1;
    i++;
  }
  return -1;
}

/** An object member whose value starts as a function (`a: () => 1`, `[k]: function () {}`). */
export function propertyStartsAsFunction(text: string, opts: { jsx: boolean }): boolean {
  const s = text.slice(0, SCAN_CAP);
  const colon = propertyColonOffset(s);
  return colon >= 0 && headIsFunction(s, colon + 1, opts.jsx);
}
