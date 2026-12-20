# Ask Nimbus lens on class fields and object-literal arrows — design

Date: 2026-12-21. Roadmap: *Later (Part 1)* → the Ask Nimbus lens does not
cover class fields (`handle = () => {}`) or object-literal arrows
(`{ onClick: () => {} }`).

## Intent

In React, Angular and Node code a large share of functions are class fields
or object-literal members written as arrows. The lens skips them today, so the
lens appears on some functions and not on their neighbours, which reads as
broken.

## How the lens decides today

`src/codelens/real-code-lens.ts` converts `vscode.executeDocumentSymbolProvider`
results: `Function`/`Method`/`Constructor` are functions; a `Variable`/
`Constant` in a JS/TS document is one when its own text starts as a function
(`startsAsFunction` in `arrow-const.ts`, a heuristic scanner) and it is not a
binding element of a destructuring. Functions nested in a function get no lens
(`collectCandidates`, geometric). The click re-matches on container, name and
kind.

TypeScript reports a class property as `Field` or `Property` (which, depends
on the TS extension's mapping; the design accepts both), and an object-literal
member written `a: () => 1` the same way, as a child of the variable holding
the object.

## Goals

- In the four JS/TS languages, a `Field`/`Property` symbol gets a lens when:
  - **its parent is a `Class`** and its own text has an initialiser that
    starts as a function (`startsAsFunction`, unchanged: `private readonly
    handle = async () => {}`, `@Input() fn = function () {}`, with a type
    annotation `h: (x: X) => void = (x) => {}`);
  - **its parent is a `Variable`, `Constant`, `Property`, `Field` or `Object`**
    (an object literal) and its value — after the first `:` at bracket depth 0,
    the name possibly quoted or computed — starts as a function
    (`propertyStartsAsFunction`, a new export reusing the same head check).
- Its kind is `"method"` (it is a member), so the click's re-match keys it
  consistently.

## Non-goals and anti-goals

- **Never** a lens on an interface or type-literal member (`h: () => void` is
  a type): only a `Class` parent or an object-holding parent qualifies, so an
  `Interface`/`TypeParameter`/`Struct`/anything else parent gets none.
- A getter or setter (`get x() {}`) is not newly covered; neither is a class
  field holding a call result (`h = debounce(() => {})`) — the head check
  judges only what starts after `=`/`:`, as today.
- A flat (`SymbolInformation`) provider carries no parent kind: no new lens
  there.
- Object literals passed as arguments are not symbols in TS's tree; out of
  scope.
- No change to the nested-function rule: an object literal inside a function
  gets no lenses.

## Design

- `toSymbolNodes(raw, parent, source)` passes each node's raw `kind` to its
  children as `parentKind`; `kindOf` gains that argument.
- `arrow-const.ts` gains `propertyStartsAsFunction(text, { jsx })`: first `:`
  at depth 0, skipping strings, comments and a `[computed]` name; then the
  existing `headIsFunction`. No `:` → false.
- Tests: the scanner cases (quoted and computed names, `async`, generic arrows
  in TSX, a ternary value, a getter with a return type), the adapter's tree
  conversion with a Class parent, an Interface parent, an object-holding
  parent, a Field and a Property kind, and a non-JS language.

## Approaches considered

1. **Parent-kind rule + the existing scanner** (chosen): small, reuses the
   tested scanner, and the parent tells a class field from an interface member.
2. **Ask the TS server for the AST**: precise but no extension API exposes it.
3. **Text-only (`=` or `:` followed by an arrow)**: cannot tell an interface
   member's type from an object member's value.

## Left to the builder

Docs wording (CLAUDE.md's lens paragraph, the roadmap item removed, the
development.md F5 line).

## Review (Antigravity, 2026-12-21) — binding

The parent's kind alone cannot tell a type from a value: `h: () => void` and
`h: () => {}` start alike, and a type literal can sit under a variable
(`const x: { h: () => void } = …`), a field (`opts: { h: () => void }`) or an
interface's property. So the rule becomes a **value context** carried down
the tree, replacing the parent-kind rule above:

1. Each node's children get a context: `class`, `object` or `none`.
   - A `Class` node's children: `class`.
   - A `Variable`/`Constant` node (any context): its children are `object` only
     when they start after its own initialiser `=` (found by the existing
     `findInitializer` on its text); otherwise `none`.
   - A `Field`/`Property` node in `class` context: children `object` only after
     its `=`; in `object` context: children `object` only after its first
     depth-0 `:`; in `none`: `none`.
   - Every other kind (Interface, Function, Method, Module, …): `none`.
   - No source text (another language, or the flat shape): `none`.
2. A `Field`/`Property` in `class` context gets a lens by `startsAsFunction`,
   **unless** `abstract` or `declare` appears before its initialiser.
   A type alias, which TS may report as a `Class`, is safe: its members have
   no `=`.
3. A `Field`/`Property` in `object` context gets a lens by
   `propertyStartsAsFunction`, which returns false on reaching a `(` at depth 0
   before the `:` (so a getter `get x(): () => void {…}` is not one).
4. `test/unit/vscode-stub.ts` gains `SymbolKind.Object`, and an absent kind
   never matches.
5. `toSymbolNodes` keeps its existing parameter order; the context is a new
   last, optional parameter.
6. A class expression (`const C = class { h = () => {} }`), `export default
   {…}`, `module.exports = {…}` and objects in arrays are not promised: what TS
   reports for them is unverified here, and the F5 pass checks them.
7. CLAUDE.md and `symbols.ts` say the flat shape gets no field or member lens.
