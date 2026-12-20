# Lens on class fields and object-literal arrows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ask Nimbus lenses on class-field arrows and object-literal arrows, never on a type.

**Architecture:** One scanner export in `arrow-const.ts`; a value context threaded through `toSymbolNodes` in `real-code-lens.ts`.

**Tech Stack:** TypeScript strict, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-21-lens-fields-design.md` (*Review* binding).

## Global Constraints

- JS/TS family only (`ARROW_LANGUAGES`); the lens kind for both new cases is `"method"`.
- `toSymbolNodes(raw, parent?, source?, ctx?)` — existing callers unchanged.

## Review Focus

1. `interface I { a: { h: () => void } }` → no lens on `h`.
2. `const x: { h: () => void } = { h: () => 1 }` → a lens on the value's `h` only (the type's `h` starts before `=`).
3. `class C { opts: { h: () => void } }` and `abstract h = () => {}` → no lens.
4. `{ get x(): () => void { return () => {} } }` reported as a Property → no lens.
5. An object member inside a function → no lens (the nested rule).

---

### Task 1: scanner + value context

**Files:** Modify `src/codelens/arrow-const.ts`, `src/codelens/real-code-lens.ts`, `src/codelens/symbols.ts` (comment), `test/unit/vscode-stub.ts`; Test `test/unit/codelens-arrow-const.test.ts`, `test/unit/codelens-real-code-lens.test.ts`; Docs `CLAUDE.md`, `docs/ROADMAP.md` (item removed), `docs/development.md` (F5 line incl. spec item 6), `docs/architecture.md` (one paragraph).

**Interfaces — Produces:** `propertyStartsAsFunction(text: string, opts: { jsx: boolean }): boolean`; `initializerOffset(text: string): number` (export of `findInitializer`, -1 none); `type LensContext = "class" | "object" | "none"`.

- [ ] Step 1: failing tests — scanner: `a: () => 1`, `'a-b': async () => {}`, `[k]: function () {}`, `a: <T,>(x: T) => x` (jsx), `a: b ? () => 1 : 2` false, `get x(): () => void {` false, `a: 1` false, no colon false. Adapter: the five Review Focus items plus a Class with `handle = () => {}` (Field and Property kinds both) → `method`; `const o = { a: () => 1 }` → lens on `a`; the same in a `python` document → none; flat shape → none.
- [ ] Step 2: fail. Step 3: implement. Step 4: full gate. Step 5: commit `feat(codelens): lens on class-field and object-literal arrows`.

## Plan review (Antigravity, 2026-12-21) — binding

1. `arrow-const.ts` exports two offset helpers, `initializerOffset` and `propertyColonOffset`, both capped at `SCAN_CAP`.
2. Children get their context per child: a parent passes `{ class }`, `{ object, after: <absolute offset> }` or `{ none }`, and a child starting at or before `after` is `none`.
3. (as 1) both helpers slice to `SCAN_CAP`.
4. `declare` is excluded beside `abstract`, in class context only; tested.
5. `SymbolKind.Object` in the stub; an absent kind never matches; tested.
6. Tests for `class C { opts = { h: () => 1 } }` and `const o = { a: { h: () => 1 } }`.
7. Review Focus 5 is asserted through `collectCandidates(toSymbolNodes(…))`.
