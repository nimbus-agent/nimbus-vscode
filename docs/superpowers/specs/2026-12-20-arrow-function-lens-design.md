# A lens on arrow-function consts — design

Roadmap item: *Later (Part 1)* → **A lens on arrow-function consts** (found 2026-12-14).

## Intent

The *Ask Nimbus* lens and *Attach Enclosing Function to Ask* skip a function written as
`const f = () => {}`, which in modern TypeScript and JavaScript is as common as a `function`
declaration. TypeScript's symbol provider reports it as a *variable*, and the lens only takes
symbols of kind Function, Method and Constructor. The owner hit this in real use. The fix should
make such a function behave exactly like a `function` declaration in both entry points, and
change nothing else.

## Goals

- A variable or constant whose initialiser is a function expression or an arrow function gets
  the lens, and is what *Attach Enclosing Function to Ask* finds for a cursor inside it.
- Forms covered: `const f = () => …`, `const f = x => …`, `const f = async (x) => …`,
  `const f = async x => …`, `const f = function (…) {…}`, `const f = async function …`,
  `const f = function* …`, a generic arrow `const f = <T,>(x: T) => …`, and each with
  `export`, `let` or `var`, and with a type annotation on the variable
  (`const f: Handler = (e) => …`, `const f: (a: number) => void = (a) => …`).

## Non-goals

- **Class fields** (`onClick = () => …`, reported as Property) and **object-literal members**
  (`{ f: () => 1 }`). A follow-up if the owner wants them; they need a different test of the
  text, since their symbol range may start at the property name, not a declaration keyword.
- **Wrapped functions**: `const f = useCallback(() => …)`, `memo(…)`, `debounce(…)`. The
  initialiser is a call, not a function; deciding which calls "return a function" is guessing.
- Languages outside the JavaScript / TypeScript family. The syntax matched is theirs.
- **Parenthesised casts**: `const f = ((x) => x) as Handler`, `(() => {}) satisfies Fn`.
  Unwrapping them safely means telling them from an IIFE (`(() => 1)()`); not worth it now.
- **Arrow consts inside a class field or object-literal arrow.** Since those members get no
  lens, a `const helper = () => 1` inside `onClick = () => { … }` gets one: the geometric
  rule sees no enclosing candidate. This is how a `function helper() {}` there already
  behaves; accepted, and noted in the architecture doc.

## Anti-goals

- A lens on an object literal, an array, a plain value or a parenthesised expression
  (`const total = (a + b) * c`).
- Two lenses on one line, or a lens on an arrow function nested inside another function.
- The lens getting slower: no extra request per symbol.

## Constraints

- `src/codelens/symbols.ts` stays pure (no `vscode`); `real-code-lens.ts` stays the only file
  there touching `vscode`.
- The lens carries an address and the click re-resolves (`rematch` on container, name, kind);
  that contract is unchanged.
- TypeScript strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, no `any`.

## Approaches

1. **Read the declaration's own text** — *chosen.* For a Variable or Constant symbol in a
   JavaScript/TypeScript-family document, take the text of its range (it is the live document
   the provider already has) and decide with a small pure test whether the initialiser starts
   as a function. No extra request; works for every form above; testable without VS Code.
2. **Ask TypeScript for the type** (a hover or definition request per variable). Rejected: one
   more request per variable on every lens refresh, slow on large files, and the answer is
   prose to parse.
3. **Every multi-line variable gets a lens.** Rejected: lenses on objects, arrays and
   configuration blocks — the anti-goal.

## Design

- **Kinds.** TypeScript reports `const` as `SymbolKind.Constant` and `let`/`var` as
  `SymbolKind.Variable`. `SymbolKindName` is unchanged (`FunctionKind | "other"`): in
  `real-code-lens.ts`, a Variable or Constant symbol becomes `"function"` when the test below
  passes and `"other"` otherwise. (Review: a `"variable"` kind name would have no consumer.)
- **The exact range, not whole lines.** For one declarator the symbol's range is the whole
  statement (`export const f = () => {}`); for several (`const a = 1, b = () => {}`) each
  declarator's range starts at its own name and ends with its own initialiser. So the test
  reads the symbol's exact range — start and end line **and character** — never whole lines,
  or `b` would be judged by `a`'s text and a long sibling could be promoted by another's
  arrow. `SymbolNode` keeps only its lines.
- **The test (pure, in `symbols.ts`).** `startsAsFunction(text: string, opts: { jsx: boolean }): boolean`,
  given the symbol's exact text, in two phases, both bounded by a 2,000-character cap:
  1. **Find the initialiser.** The first `=` at depth 0 that is not part of `=>`, `==`, `===`,
     `!=`, `<=` or `>=`. Depth counts `()`, `[]`, `{}` **and `<>`**, since a type annotation
     may hold `<T = string>` or `(a: number) => void`. Comments, `'…'`, `"…"` and template
     literals (`` `…${…}…` ``) are skipped. No such `=` (a declaration without an initialiser)
     is false.
  2. **Judge only the head after it** — never "the first `=>` anywhere", since a type
     annotation, a generic constraint (`<T extends () => void>`), a parameter default
     (`(cb = () => {}) =>`) or a curried return type can each hold an earlier `=>`. After
     whitespace and comments:
     - `async` is a modifier only when followed by a word boundary and not by `=>`
       (`async => async + 1` is an arrow whose parameter is called `async`);
     - `function` at a word boundary, optionally followed by `*` — true
       (`functionName` is not `function`);
     - an identifier then `=>` — true;
     - an optional type-parameter list `<…>` (nested `<>` tracked, `=>` inside it ignored),
       then a parenthesised parameter list whose matching `)` is followed by `=>` directly,
       or by `:` and a return type scanned at depth 0 up to `=>` — true; a `;` or `,` at
       depth 0 first, or anything else after the `)`, is false
       (`(a as Foo).map(x => x)`, `(cond) ? a : () => {}`, `(fn)(() => {})`);
     - in a `.jsx`/`.tsx` document (`opts.jsx`), a type-parameter list counts only when it
       holds a `,` or `extends` at its top level (`<T,>`, `<T extends X>`), the forms TSX
       requires — so a JSX element such as `<Foo>(x) => 1</Foo>` is not mistaken for one;
     - anything else — false.
- **Destructuring is not a declaration.** For `const { a = () => {} } = obj` TypeScript
  reports `a` with the range `a = () => {}`, which passes the test. So the adapter also reads
  up to 2,000 characters before the symbol's start, back to the nearest `const`, `let` or
  `var` at a word boundary; if the text between that keyword and the symbol holds an
  unclosed `{` or `[`, the symbol is a binding element and stays `"other"`. Pure helper:
  `insideBindingPattern(before: string): boolean`.
- **One lens per line.** Several declarators can now be candidates on one line
  (`const a = () => 1, b = () => 2`). `collectCandidates` keeps the first candidate on a
  start line and drops later ones, so the architecture's "no two candidates share a start
  line" stays true and *Attach Enclosing Function* still finds the one on that line.
- **Conversion.** `toSymbolNodes` takes an optional text source (`textOf(range)` for the exact
  range, `textBefore(position)` for the destructuring check), supplied only for documents
  whose `languageId` is `javascript`, `javascriptreact`, `typescript` or `typescriptreact`
  (`jsx` true for the two `react` ones). Without it — any other language — a Variable or
  Constant stays `"other"`, as today.
- **Everything downstream is unchanged.** `collectCandidates`' geometric rule drops an arrow
  function nested in another function; `rematch` keys on kind `"function"`, so a lens drawn
  for an arrow const re-matches it; *Attach Enclosing Function* uses the same candidates.
- **Where the text comes from.** `provideCodeLenses` passes its own document straight in; the
  click's `fetchFunctionCandidates(path)` opens it with `workspace.openTextDocument` inside
  the existing `try`, so a failure still means "no candidates", never a toast. The click's existing read-before/read-after equality check still guards against
  an edit between the read and the symbol lookup.
- **Tests.** `test/unit/vscode-stub.ts` gains `SymbolKind.Constant = 13` (and Variable if
  missing) and a `languageId` / `getText(range)` on its documents; `fetchFunctionCandidates`
  gets unit tests (it has none). Every example in Goals, Non-goals, Anti-goals and this
  section is a `startsAsFunction` / `insideBindingPattern` / conversion test.
- **Docs.** `CLAUDE.md` (the lens description), `docs/architecture.md` (*The Ask Nimbus lens*:
  this decision and the rejected alternatives), `docs/ROADMAP.md` (item removed, class fields
  noted as a possible follow-up), `docs/development.md` (a real-editor check).

## Left to the builder

- The exact scanner shape, as long as the cases in Goals and Anti-goals are tests.
- Whether the 2,000-character cap is measured from the symbol's start or the `=`.

## Review

Reviewed by Antigravity (2026-12-20). Its ten findings are folded in above: exact ranges
instead of whole lines; a two-phase scan instead of stopping at the first `=>`; `:` required
before a return type; `<>` depth, template literals and the TSX type-parameter rule; the
destructuring check; word boundaries and `async` as a parameter name; parenthesised casts
as a non-goal; arrow consts inside class-field arrows as an accepted consequence; no new
kind name; the stub and `fetchFunctionCandidates` tests.
