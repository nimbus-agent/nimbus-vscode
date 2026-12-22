/**
 * The search picker's live preview of the highlighted hit. Unlike the openers
 * in `editor-tabs.ts`, which mint a URI per call, this one has ONE fixed URI:
 * each highlight replaces the text and fires onDidChange, so arrowing through
 * results repaints a single tab rather than opening a tab per row. `.txt` keeps
 * it plain text — the content is index data and is never rendered as Markdown
 * or HTML.
 *
 * It opens as a preview tab in the active group without taking focus, so the
 * Quick Pick keeps the keyboard. `close` touches only that tab, and only while
 * it is still a preview the user has not pinned (or, with preview tabs turned
 * off, any unpinned copy): a tab they chose to keep is theirs.
 */
import { errMsg, type Logger } from "../logging.js";
import { uniqueScheme } from "../unique-scheme.js";
import type { DisposableLike } from "../vscode-shim.js";
import type { SearchPreview } from "./deps.js";

interface PreviewProvider<U, E> {
  onDidChange?: E;
  provideTextDocumentContent(uri: U): string;
}

interface PreviewTab {
  readonly input: unknown;
  readonly isPinned: boolean;
  readonly isPreview: boolean;
}

export interface ChangeEmitter<U, E> {
  readonly event: E;
  fire(uri: U): void;
  dispose(): void;
}

export interface PreviewApi<U extends { toString(): string }, D, E, C, T extends PreviewTab> {
  readonly Uri: { parse(value: string): U };
  readonly TabInputText: abstract new (uri: U) => { readonly uri: U };
  readonly ViewColumn: { readonly Active: C };
  readonly workspace: {
    registerTextDocumentContentProvider(
      scheme: string,
      provider: PreviewProvider<U, E>,
    ): DisposableLike;
    openTextDocument(uri: U): PromiseLike<D>;
    getConfiguration(section: string): { get<V>(key: string): V | undefined };
  };
  readonly window: {
    readonly visibleTextEditors: ReadonlyArray<{ readonly document: { readonly uri: U } }>;
    readonly tabGroups:
      | {
          readonly all: ReadonlyArray<{ readonly tabs: ReadonlyArray<T> }>;
          close(tab: T): PromiseLike<unknown>;
        }
      | undefined;
    showTextDocument(
      doc: D,
      options: { preview: boolean; preserveFocus: boolean; viewColumn: C },
    ): PromiseLike<unknown>;
  };
}

export function searchPreviewTab<U extends { toString(): string }, D, E, C, T extends PreviewTab>(
  api: PreviewApi<U, D, E, C, T>,
  changed: ChangeEmitter<U, E>,
  ctx: { subscriptions: DisposableLike[] },
  log: Logger,
): SearchPreview {
  const scheme = uniqueScheme("nimbus-search-preview");
  const uri = api.Uri.parse(`${scheme}:/Search preview.txt`);
  const key = uri.toString();
  let text = "";
  let registered = false;
  const provider: PreviewProvider<U, E> = {
    onDidChange: changed.event,
    provideTextDocumentContent: () => text,
  };
  const isVisible = (): boolean =>
    api.window.visibleTextEditors.some((e) => e.document.uri.toString() === key);
  // The open in flight, if any. A close that arrives mid-open (the picker hid
  // before the tab appeared) waits for it, or the tab would open after the
  // picker had gone and nothing would close it.
  let opening: Promise<void> | undefined;
  return {
    show: async (next) => {
      if (!registered) {
        ctx.subscriptions.push(
          api.workspace.registerTextDocumentContentProvider(scheme, provider),
          changed,
        );
        registered = true;
      }
      text = next;
      changed.fire(uri);
      // An open already under way will show the text just fired.
      if (opening !== undefined) return opening;
      if (isVisible()) return;
      const open = (async (): Promise<void> => {
        const doc = await api.workspace.openTextDocument(uri);
        await api.window.showTextDocument(doc, {
          preview: true,
          preserveFocus: true,
          viewColumn: api.ViewColumn.Active,
        });
      })();
      opening = open;
      try {
        await open;
      } finally {
        if (opening === open) opening = undefined;
      }
    },
    close: async () => {
      // Settled either way: a failed open leaves no tab, and show reports it.
      await opening?.catch(() => undefined);
      try {
        // Typed as always present by VS Code; read defensively all the same.
        const groups = api.window.tabGroups;
        if (groups === undefined) return;
        // With preview tabs turned off VS Code ignores `preview: true`, so the
        // tab opened as an ordinary one; it is still ours unless pinned.
        const previewsOff =
          api.workspace.getConfiguration("workbench.editor").get<boolean>("enablePreview") ===
          false;
        for (const group of groups.all) {
          for (const tab of group.tabs) {
            if (
              tab.input instanceof api.TabInputText &&
              tab.input.uri.toString() === key &&
              !tab.isPinned &&
              (tab.isPreview || previewsOff)
            ) {
              await groups.close(tab);
            }
          }
        }
      } catch (e) {
        log.debug(`search preview: could not close the tab: ${errMsg(e)}`);
      }
    },
  };
}
