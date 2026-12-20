import * as vscode from "vscode";

import type { Logger } from "../logging.js";
import {
  initializerOffset,
  insideBindingPattern,
  propertyColonOffset,
  propertyStartsAsFunction,
  SCAN_CAP,
  startsAsFunction,
} from "./arrow-const.js";
import {
  collectCandidates,
  type FunctionCandidate,
  type LensArg,
  pickWriteLevel,
  type SymbolKindName,
  type SymbolNode,
} from "./symbols.js";

// Thin vscode-API glue — mirrors diagnostics/real-provider.ts. Which functions
// get a lens, and how a click finds its function again, live in symbols.ts and
// commands.ts, which carry the tests.

// `file` only: an untitled buffer, a notebook cell and a virtual document — our
// own reply tabs included — have no path to attach.
const SELECTOR: vscode.DocumentSelector = { scheme: "file" };
const SETTING = "codeLens.enabled";
export const ATTACH_FUNCTION_COMMAND = "nimbus.attachFunctionToAsk";
export const LENS_TITLE = "$(comment-discussion) Ask Nimbus";

function kindName(kind: unknown): SymbolKindName {
  switch (kind) {
    case vscode.SymbolKind.Function:
      return "function";
    case vscode.SymbolKind.Method:
      return "method";
    case vscode.SymbolKind.Constructor:
      return "constructor";
    default:
      return "other";
  }
}

interface Point {
  readonly line: number;
  readonly character: number;
}

function pointOf(position: unknown): Point | undefined {
  if (typeof position !== "object" || position === null) return undefined;
  const p = position as { line?: unknown; character?: unknown };
  if (typeof p.line !== "number") return undefined;
  return { line: p.line, character: typeof p.character === "number" ? p.character : 0 };
}

function rangeOf(range: unknown): { start: Point; end: Point } | undefined {
  if (typeof range !== "object" || range === null) return undefined;
  const r = range as { start?: unknown; end?: unknown };
  const start = pointOf(r.start);
  const end = pointOf(r.end);
  return start === undefined || end === undefined ? undefined : { start, end };
}

const ARROW_LANGUAGES: ReadonlyMap<string, boolean> = new Map([
  ["javascript", false],
  ["typescript", false],
  ["javascriptreact", true],
  ["typescriptreact", true],
]);

/** A document's text, for judging whether a Variable/Constant is a function. */
export interface SourceText {
  readonly text: string;
  /** A .jsx/.tsx document: the scanner reads `<T>` as JSX there. */
  readonly jsx: boolean;
  /** Line and character to an offset; the line and the character are both clamped. */
  offsetAt(line: number, character: number): number;
}

/** Only the JavaScript/TypeScript family: undefined for any other language. */
export function sourceTextOf(text: string, languageId: string): SourceText | undefined {
  const jsx = ARROW_LANGUAGES.get(languageId);
  if (jsx === undefined) return undefined;
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return {
    text,
    jsx,
    offsetAt(line: number, character: number): number {
      if (line < 0) return 0;
      const start = starts[line];
      if (start === undefined) return text.length;
      const next = starts[line + 1];
      // The line's own length, without its line break (\n or \r\n).
      let end = next === undefined ? text.length : next - 1;
      if (end > start && text[end - 1] === "\r") end--;
      return start + Math.min(Math.max(0, character), end - start);
    },
  };
}

const DECLARATION_START = /^(?:export|const|let|var)\b/;

/** A Variable/Constant symbol whose own text declares a function. */
function declaresFunction(range: { start: Point; end: Point }, source: SourceText): boolean {
  const from = source.offsetAt(range.start.line, range.start.character);
  const to = source.offsetAt(range.end.line, range.end.character);
  const own = source.text.slice(from, Math.min(to, from + SCAN_CAP));
  if (!startsAsFunction(own, { jsx: source.jsx })) return false;
  // A whole statement is never a binding element; a bare declarator may be one.
  if (DECLARATION_START.test(own)) return true;
  return !insideBindingPattern(source.text.slice(Math.max(0, from - SCAN_CAP), from));
}

// Where a symbol sits, for telling a value from a type: `h: () => void` and
// `h: () => {}` start alike, and a type literal can sit under a variable's
// annotation, a field or an interface. A class's members are `class`; a
// member of an object literal that is a value is `object`; anything else is
// `none`. A parent hands its children a context; an `object` one applies only
// to children that start after the parent's `=` (or, for a member, its `:`),
// so the members of an annotation's type, which start before it, are `none`.
type LensContext = "class" | "object" | "none";
type ChildContext =
  | { readonly kind: "class" }
  | { readonly kind: "object"; readonly after: number }
  | { readonly kind: "none" };
const NO_CONTEXT: ChildContext = { kind: "none" };

type Span = { start: Point; end: Point };

function ownText(range: Span, source: SourceText): { from: number; text: string } {
  const from = source.offsetAt(range.start.line, range.start.character);
  const to = source.offsetAt(range.end.line, range.end.character);
  return { from, text: source.text.slice(from, Math.min(to, from + SCAN_CAP)) };
}

function contextOf(given: ChildContext, range: Span, source: SourceText | undefined): LensContext {
  if (source === undefined || given.kind === "none") return "none";
  if (given.kind === "class") return "class";
  return source.offsetAt(range.start.line, range.start.character) > given.after ? "object" : "none";
}

const isMember = (kind: unknown): boolean =>
  kind === vscode.SymbolKind.Field || kind === vscode.SymbolKind.Property;

/** The children's context: a value region after this symbol's `=` or `:`, a class body, or none. */
function childContextOf(
  kind: unknown,
  own: LensContext,
  range: Span,
  source: SourceText | undefined,
): ChildContext {
  if (source === undefined) return NO_CONTEXT;
  if (kind === vscode.SymbolKind.Class) return { kind: "class" };
  const valueStart = (offset: (text: string) => number): ChildContext => {
    const { from, text } = ownText(range, source);
    const at = offset(text);
    return at < 0 ? NO_CONTEXT : { kind: "object", after: from + at };
  };
  if (kind === vscode.SymbolKind.Variable || kind === vscode.SymbolKind.Constant) {
    return valueStart(initializerOffset);
  }
  if (!isMember(kind)) return NO_CONTEXT;
  if (own === "class") return valueStart(initializerOffset);
  if (own === "object") return valueStart(propertyColonOffset);
  return NO_CONTEXT;
}

/** A class field holding a function; an `abstract` or `declare` one has no body to ask about. */
function classFieldIsFunction(range: Span, source: SourceText): boolean {
  const { text } = ownText(range, source);
  if (!startsAsFunction(text, { jsx: source.jsx })) return false;
  return !/\b(?:abstract|declare)\b/.test(text.slice(0, initializerOffset(text)));
}

function memberKind(range: Span, source: SourceText, own: LensContext): SymbolKindName {
  if (own === "class") return classFieldIsFunction(range, source) ? "method" : "other";
  if (own === "object") {
    return propertyStartsAsFunction(ownText(range, source).text, { jsx: source.jsx })
      ? "method"
      : "other";
  }
  return "other";
}

function kindOf(
  kind: unknown,
  range: Span,
  source: SourceText | undefined,
  own: LensContext = "none",
): SymbolKindName {
  const named = kindName(kind);
  if (named !== "other" || source === undefined) return named;
  if (isMember(kind)) return memberKind(range, source, own);
  if (kind !== vscode.SymbolKind.Variable && kind !== vscode.SymbolKind.Constant) return named;
  return declaresFunction(range, source) ? "function" : "other";
}

// `parent` is the full ancestor path ("One.A"), not just the parent's name:
// One.A.init and Two.A.init must key apart, or deleting one would let its
// stale lens re-match the other as the "unique" survivor.
function toNode(
  raw: unknown,
  parent: string,
  source?: SourceText,
  given: ChildContext = NO_CONTEXT,
): SymbolNode | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const s = raw as Record<string, unknown>;
  if (typeof s.name !== "string") return undefined;
  // Tree first. executeDocumentSymbolProvider maps every result through
  // VS Code's MergedInfo — a SymbolInformation that is ALSO a DocumentSymbol,
  // carrying `location` and `containerName: ""` beside `range` and `children`
  // — so testing for `location` first would flatten every real result and
  // drop every class member. Only an entry without `children` is flat.
  if (!Array.isArray(s.children)) {
    const range = rangeOf((s.location as { range?: unknown } | null)?.range);
    if (range === undefined) return undefined;
    const container = typeof s.containerName === "string" ? s.containerName : "";
    return {
      name: s.name,
      kind: kindOf(s.kind, range, source),
      container,
      startLine: range.start.line,
      endLine: range.end.line,
      children: [],
    };
  }
  const range = rangeOf(s.range);
  if (range === undefined) return undefined;
  const own = contextOf(given, range, source);
  // A FLAT provider's results arrive merged too — `children: []` beside the
  // provider's own `containerName` — so at top level that name is the only
  // container there is; a real tree leaves it "".
  const supplied = typeof s.containerName === "string" ? s.containerName : "";
  const container = parent !== "" ? parent : supplied;
  return {
    name: s.name,
    kind: kindOf(s.kind, range, source, own),
    container,
    startLine: range.start.line,
    endLine: range.end.line,
    children: toSymbolNodes(
      s.children,
      container === "" ? s.name : `${container}.${s.name}`,
      source,
      childContextOf(s.kind, own, range, source),
    ),
  };
}

/** DocumentSymbol[] | SymbolInformation[] | undefined → plain nodes; junk entries are skipped. */
export function toSymbolNodes(
  raw: unknown,
  parent = "",
  source?: SourceText,
  context: ChildContext = NO_CONTEXT,
): SymbolNode[] {
  if (!Array.isArray(raw)) return [];
  const nodes: SymbolNode[] = [];
  for (const entry of raw) {
    const node = toNode(entry, parent, source, context);
    if (node !== undefined) nodes.push(node);
  }
  return nodes;
}

/** A document-like value's text, when it has one of the four languages. */
function sourceOf(document: unknown): SourceText | undefined {
  if (typeof document !== "object" || document === null) return undefined;
  const d = document as { languageId?: unknown; getText?: unknown };
  if (typeof d.languageId !== "string" || typeof d.getText !== "function") return undefined;
  if (!ARROW_LANGUAGES.has(d.languageId)) return undefined;
  const text: unknown = (d.getText as () => unknown).call(document);
  return typeof text === "string" ? sourceTextOf(text, d.languageId) : undefined;
}

async function candidatesFor(
  uri: vscode.Uri,
  log: Logger,
  document?: unknown,
): Promise<FunctionCandidate[]> {
  try {
    const source = sourceOf(document ?? (await vscode.workspace.openTextDocument(uri)));
    const raw: unknown = await vscode.commands.executeCommand(
      "vscode.executeDocumentSymbolProvider",
      uri,
    );
    return collectCandidates(toSymbolNodes(raw, "", source));
  } catch (e) {
    // A passive surface: a language whose symbol provider fails gets no
    // lenses, never a toast.
    log.debug(`codelens: document symbols failed for ${uri.fsPath}: ${String(e)}`);
    return [];
  }
}

/** The document's function candidates as they are now. */
export function fetchFunctionCandidates(path: string, log: Logger): Promise<FunctionCandidate[]> {
  return candidatesFor(vscode.Uri.file(path), log);
}

export function registerFunctionCodeLens(opts: { enabled: () => boolean; log: Logger }): {
  dispose(): void;
} {
  const changed = new vscode.EventEmitter<void>();
  const watch = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration(`nimbus.${SETTING}`)) changed.fire();
  });
  const registration = vscode.languages.registerCodeLensProvider(SELECTOR, {
    onDidChangeCodeLenses: changed.event,
    provideCodeLenses: async (document) => {
      if (!opts.enabled()) return [];
      const candidates = await candidatesFor(document.uri, opts.log, document);
      return candidates.map((c) => {
        const arg: LensArg = { path: document.uri.fsPath, ...c };
        const at = new vscode.Position(c.startLine, 0);
        return new vscode.CodeLens(new vscode.Range(at, at), {
          title: LENS_TITLE,
          command: ATTACH_FUNCTION_COMMAND,
          arguments: [arg],
        });
      });
    },
  });
  return {
    dispose: () => {
      registration.dispose();
      watch.dispose();
      changed.dispose();
    },
  };
}

const TARGET = {
  workspace: vscode.ConfigurationTarget.Workspace,
  global: vscode.ConfigurationTarget.Global,
} as const;

/**
 * Flips the setting where its effective value comes from — workspace if it is
 * set there, else user. Unscoped on purpose: the setting is window-scoped (no
 * `scope` in package.json), so it has no folder level, and VS Code rejects a
 * folder-level write for it — while a scoped inspect() in a single-folder
 * workspace can report the workspace value as a folder value.
 */
export async function toggleCodeLensSetting(): Promise<void> {
  await toggleNimbusBooleanSetting(SETTING);
}

/**
 * Flips a window-scoped boolean `nimbus.*` setting (default `true`) at the level
 * its value comes from, by the same rule as the lens toggle above.
 */
export async function toggleNimbusBooleanSetting(key: string): Promise<void> {
  const config = vscode.workspace.getConfiguration("nimbus");
  const current = config.get<boolean>(key, true);
  const level = pickWriteLevel(config.inspect<boolean>(key));
  await config.update(key, !current, TARGET[level]);
}
