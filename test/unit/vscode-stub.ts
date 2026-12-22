// The `vscode` module the unit tests run against (aliased in vitest.config.ts). A test imports it by
// path, the same module instance "vscode" resolves to, for the members the real API types do not
// declare (captured providers) or declare read-only (activeTextEditor, workspaceFolders), which it seeds.

export {
  CodeAction,
  CodeActionKind,
  type CodeActionsProviderLike,
  CodeLens,
  type CodeLensProviderLike,
  ConfigurationTarget,
  EventEmitter,
  Hover,
  type HoverProviderLike,
  languages,
  MarkdownString,
  Position,
  QuickPickItemKind,
  Range,
  Selection,
  SymbolKind,
  TabInputText,
} from "./vscode-stub/editor-types.js";
export { window } from "./vscode-stub/window.js";

export const workspace = {
  getConfiguration: (_section: string) => ({
    get: (_key: string, dflt: unknown) => dflt,
  }),
  onDidChangeConfiguration: () => ({ dispose: () => undefined }),
  registerTextDocumentContentProvider: (_scheme: string, _provider: unknown) => ({
    dispose: () => undefined,
  }),
  // lineCount: what a caller clamping a line reads; a test overrides the default.
  defaultLineCount: 1,
  openTextDocument: async (
    uri: unknown,
  ): Promise<{
    uri: unknown;
    lineCount?: number;
    languageId?: string;
    getText?: () => string;
  }> => ({
    uri,
    lineCount: workspace.defaultLineCount,
  }),
  onDidSaveTextDocument: (_h: (doc: unknown) => void) => ({ dispose: () => undefined }),
  onDidGrantWorkspaceTrust: (_h: () => void) => ({ dispose: () => undefined }),
  isTrusted: true,
  workspaceFolders: undefined as Array<{ uri: { fsPath: string } }> | undefined,
  // Every open document, focused or not. Assignable, so a test can seed it and
  // drive a path-based document lookup.
  textDocuments: [] as Array<{
    uri: { fsPath: string; scheme: string };
    isDirty: boolean;
    getText(): string;
  }>,
  fs: {
    writeFile: async (_uri: unknown, _content: Uint8Array) => undefined,
  },
};
export const commands = {
  registerCommand: () => ({ dispose: () => undefined }),
  executeCommand: async () => undefined,
};
export const chat = {
  createChatParticipant: (_id: string, _handler: unknown) => ({
    dispose: () => undefined,
  }),
};
export const lm = {
  registerTool: (_name: string, _tool: unknown) => ({ dispose: () => undefined }),
};
// The built-in git extension, as src/scm/real-git.ts reaches it. No extension by
// default — as in a window where git is disabled — so activation in the other
// suites resolves "git unavailable" quietly. A test that needs one stands it in
// with vi.spyOn(extensions, "getExtension").
export const extensions = {
  getExtension: (_id: string): unknown => undefined,
};
export class LanguageModelTextPart {
  constructor(public value: string) {}
}
export class LanguageModelToolResult {
  constructor(public content: unknown[]) {}
}
export const env = {
  openExternal: async () => true,
  clipboard: { writeText: async (_text: string): Promise<void> => undefined },
  isTelemetryEnabled: false,
};
export class ThemeColor {
  constructor(public id: string) {}
}
export class ThemeIcon {
  constructor(public id: string) {}
}
export const Uri = {
  // Splits the query and fragment, as the real vscode.Uri.parse does. This
  // matters: a virtual-document path carrying "?" or "#" comes back TRUNCATED,
  // and a content provider that keys its map on the untruncated path silently
  // serves "". That shipped once — the brief titles end in "?", so their
  // read-only tabs opened empty — precisely because this stub used to hand back
  // the whole string as `path` and no unit test could reproduce it.
  //
  // `authority` and `fsPath` are split out too (the drop handler reads both),
  // and a strict parse of a string with no scheme throws, as the real one does.
  // fsPath only drops the leading "/" before a drive letter; separators are
  // left alone so tests read the same on every platform.
  parse: (s: string, strict?: boolean) => {
    const m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(s);
    if (strict === true && m === null) throw new Error(`[UriError]: Scheme is missing: ${s}`);
    const scheme = s.split(":")[0] ?? "";
    let rest = s.slice(scheme.length + 1);
    const hash = rest.indexOf("#");
    const fragment = hash >= 0 ? rest.slice(hash + 1) : "";
    rest = hash >= 0 ? rest.slice(0, hash) : rest;
    const q = rest.indexOf("?");
    const query = q >= 0 ? rest.slice(q + 1) : "";
    rest = q >= 0 ? rest.slice(0, q) : rest;
    let authority = "";
    let path = rest;
    if (rest.startsWith("//")) {
      const slash = rest.indexOf("/", 2);
      authority = slash >= 0 ? rest.slice(2, slash) : rest.slice(2);
      path = slash >= 0 ? rest.slice(slash) : "";
    }
    let decoded = path;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      // Leave a malformed escape as written.
    }
    const fsPath = /^\/[A-Za-z]:/.test(decoded) ? decoded.slice(1) : decoded;
    return { toString: () => s, scheme, authority, path, fsPath, query, fragment };
  },
  // Builds a Uri from its parts WITHOUT parsing, as the real vscode.Uri.from
  // does: a "?" or "#" in `path` stays in the path.
  from: (c: {
    scheme: string;
    path?: string;
    authority?: string;
    query?: string;
    fragment?: string;
  }) => ({
    toString: () => `${c.scheme}:${c.path ?? ""}`,
    scheme: c.scheme,
    authority: c.authority ?? "",
    path: c.path ?? "",
    fsPath: c.path ?? "",
    query: c.query ?? "",
    fragment: c.fragment ?? "",
  }),
  file: (p: string) => ({ toString: () => p, fsPath: p, scheme: "file" }),
  joinPath: (base: { toString(): string }, ...segments: string[]) => ({
    toString: () => [base.toString(), ...segments].join("/"),
    scheme: "file",
  }),
};
// Combines several disposables into one, as the real vscode.Disposable.from
// does — used by real-context-view.ts to return a single Disposable for all
// of its event-listener registrations.
export class Disposable {
  constructor(private readonly onDispose: () => void) {}
  dispose(): void {
    this.onDispose();
  }
  static from(...disposables: ReadonlyArray<{ dispose(): void }>): Disposable {
    return new Disposable(() => {
      for (const d of disposables) d.dispose();
    });
  }
}
export enum TextEditorRevealType {
  Default = 0,
  InCenter = 1,
  InCenterIfOutsideViewport = 2,
  AtTop = 3,
}
export enum ViewColumn {
  Beside = -2,
  Active = -1,
  One = 1,
}
export enum StatusBarAlignment {
  Left = 1,
  Right = 2,
}
