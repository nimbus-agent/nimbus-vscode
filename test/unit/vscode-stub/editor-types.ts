// The stub's editor value types (positions, lenses, hovers, actions) and the `vscode.languages` providers.

export enum QuickPickItemKind {
  Separator = -1,
  Default = 0,
}
// A text-editor tab's input; the preview opener matches on its uri.
export class TabInputText {
  constructor(public uri: { toString(): string }) {}
}

// Hover support. `isTrusted` is a plain field here, but it is load-bearing in
// the real API: without it the `command:` link in a peek hover is inert.
//
// `appendText` escapes as the real one does (markdown syntax characters
// backslash-escaped, a newline made a paragraph break), so a test can see that
// reviewer text carrying `[x](command:…)` cannot become a link.
export class MarkdownString {
  isTrusted: boolean | { readonly enabledCommands: readonly string[] } = false;
  supportHtml = false;
  constructor(public value: string = "") {}
  appendText(value: string): this {
    // VS Code's escapeMarkdownSyntaxTokens set, then `>` and newlines as its
    // appendText does. (Its spaces-to-&nbsp; step is left out: it changes no
    // markup, only how much space renders.)
    this.value += value
      .replace(/[\\`*_{}[\]()#+\-!~]/g, "\\$&")
      .replace(/>/g, "\\>")
      .replace(/\n/g, "\n\n");
    return this;
  }
  appendMarkdown(value: string): this {
    this.value += value;
    return this;
  }
}

export class Hover {
  constructor(public contents: unknown) {}
}

// Code-action support. `append` keeps the real API's empty-value guard, so
// `Empty.append("quickfix.nimbus.explain")` yields that string rather than a
// leading-dot variant.
export class CodeActionKind {
  static readonly Empty = new CodeActionKind("");
  static readonly QuickFix = new CodeActionKind("quickfix");
  constructor(public readonly value: string) {}
  append(parts: string): CodeActionKind {
    return new CodeActionKind(this.value ? `${this.value}.${parts}` : parts);
  }
}

export class CodeAction {
  command?: { command: string; title: string; arguments?: unknown[] };
  diagnostics?: unknown[];
  isPreferred?: boolean;
  // Declared, though real-provider.ts must never set it: a code action carrying
  // an `edit` is APPLIED the instant the user picks it. A test can only assert
  // it stayed undefined if the field exists to be read.
  edit?: unknown;
  constructor(
    public title: string,
    public kind?: CodeActionKind,
  ) {}
}

export interface CodeActionsProviderLike {
  provideCodeActions(
    document: unknown,
    range: unknown,
    context: { diagnostics: readonly unknown[] },
  ): CodeAction[] | undefined;
}

export interface HoverProviderLike {
  provideHover(document: unknown, position: unknown, token: unknown): Promise<unknown>;
}

export interface CodeLensProviderLike {
  onDidChangeCodeLenses?: (listener: () => void) => { dispose(): void };
  provideCodeLenses(document: unknown, token: unknown): unknown;
}
export class CodeLens {
  constructor(
    public range: Range,
    public command?: { title: string; command: string; arguments?: unknown[] },
  ) {}
}
// The real numeric values: the adapter maps them, so the stub must agree.
export enum SymbolKind {
  File = 0,
  Module = 1,
  Namespace = 2,
  Package = 3,
  Class = 4,
  Method = 5,
  Property = 6,
  Field = 7,
  Constructor = 8,
  Enum = 9,
  Interface = 10,
  Function = 11,
  Variable = 12,
  Constant = 13,
  Object = 18,
}
export enum ConfigurationTarget {
  Global = 1,
  Workspace = 2,
  WorkspaceFolder = 3,
}
export class EventEmitter<T> {
  private listeners: Array<(e: T) => void> = [];
  readonly event = (listener: (e: T) => void) => {
    this.listeners.push(listener);
    return { dispose: () => undefined };
  };
  fire(e: T): void {
    for (const l of this.listeners) l(e);
  }
  dispose(): void {
    this.listeners = [];
  }
}
export const languages = {
  // Captured for the same reason as lastCodeActionsProvider below: what
  // real-hover.ts guarantees is that the MarkdownString it hands back carries
  // `isTrusted` — without which the hover's "Why? →" command link is inert —
  // and nothing could observe that while the provider went straight in the bin.
  lastHoverProvider: undefined as HoverProviderLike | undefined,
  lastHoverSelector: undefined as unknown,
  // Every registration, in order: activation registers two hover providers
  // (the review card and the blame peek), and `lastHoverProvider` names only
  // the latest.
  hoverProviders: [] as Array<{ selector: unknown; provider: HoverProviderLike }>,
  registerHoverProvider: (selector: unknown, provider: unknown) => {
    languages.lastHoverSelector = selector;
    languages.lastHoverProvider = provider as HoverProviderLike;
    languages.hoverProviders.push({ selector, provider: provider as HoverProviderLike });
    return { dispose: () => undefined };
  },
  // Captured, not discarded, so a test can DRIVE the registered provider.
  // real-provider.ts guarantees every action carries a command and no `edit`,
  // and never sets `isPreferred` — both guarantees are the ABSENCE of an
  // assignment in glue, which nothing could observe while the provider went
  // straight in the bin. Read it as `languages.lastCodeActionsProvider`;
  // disposing does not clear it, so registration order is what decides.
  lastCodeActionsProvider: undefined as CodeActionsProviderLike | undefined,
  registerCodeActionsProvider: (_selector: unknown, provider: unknown, _metadata?: unknown) => {
    languages.lastCodeActionsProvider = provider as CodeActionsProviderLike;
    return { dispose: () => undefined };
  },
  // Captured so a test can drive real-code-lens.ts's provider directly.
  lastCodeLensSelector: undefined as unknown,
  lastCodeLensProvider: undefined as CodeLensProviderLike | undefined,
  registerCodeLensProvider: (selector: unknown, provider: unknown) => {
    languages.lastCodeLensSelector = selector;
    languages.lastCodeLensProvider = provider as CodeLensProviderLike;
    return { dispose: () => undefined };
  },
  getDiagnostics: (_uri: unknown) => [] as unknown[],
  onDidChangeDiagnostics: (_h: (e: unknown) => void) => ({ dispose: () => undefined }),
};
export class Position {
  constructor(
    public line: number,
    public character: number,
  ) {}
}
export class Range {
  constructor(
    public start: Position,
    public end: Position,
  ) {}
}
// vscode.Selection(anchor, active) — the line opener selects a whole line.
export class Selection extends Range {
  constructor(
    public anchor: Position,
    public active: Position,
  ) {
    super(anchor, active);
  }
}
