import * as vscode from "vscode";

import type { Logger } from "../logging.js";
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

function lineOf(position: unknown): number | undefined {
  if (typeof position !== "object" || position === null) return undefined;
  const line = (position as { line?: unknown }).line;
  return typeof line === "number" ? line : undefined;
}

function rangeOf(range: unknown): { startLine: number; endLine: number } | undefined {
  if (typeof range !== "object" || range === null) return undefined;
  const r = range as { start?: unknown; end?: unknown };
  const startLine = lineOf(r.start);
  const endLine = lineOf(r.end);
  return startLine === undefined || endLine === undefined ? undefined : { startLine, endLine };
}

// `parent` is the full ancestor path ("One.A"), not just the parent's name:
// One.A.init and Two.A.init must key apart, or deleting one would let its
// stale lens re-match the other as the "unique" survivor.
function toNode(raw: unknown, parent: string): SymbolNode | undefined {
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
    return { name: s.name, kind: kindName(s.kind), container, ...range, children: [] };
  }
  const range = rangeOf(s.range);
  if (range === undefined) return undefined;
  // A FLAT provider's results arrive merged too — `children: []` beside the
  // provider's own `containerName` — so at top level that name is the only
  // container there is; a real tree leaves it "".
  const supplied = typeof s.containerName === "string" ? s.containerName : "";
  const container = parent !== "" ? parent : supplied;
  return {
    name: s.name,
    kind: kindName(s.kind),
    container,
    ...range,
    children: toSymbolNodes(s.children, container === "" ? s.name : `${container}.${s.name}`),
  };
}

/** DocumentSymbol[] | SymbolInformation[] | undefined → plain nodes; junk entries are skipped. */
export function toSymbolNodes(raw: unknown, parent = ""): SymbolNode[] {
  if (!Array.isArray(raw)) return [];
  const nodes: SymbolNode[] = [];
  for (const entry of raw) {
    const node = toNode(entry, parent);
    if (node !== undefined) nodes.push(node);
  }
  return nodes;
}

async function candidatesFor(uri: vscode.Uri, log: Logger): Promise<FunctionCandidate[]> {
  try {
    const raw: unknown = await vscode.commands.executeCommand(
      "vscode.executeDocumentSymbolProvider",
      uri,
    );
    return collectCandidates(toSymbolNodes(raw));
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
      const candidates = await candidatesFor(document.uri, opts.log);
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
