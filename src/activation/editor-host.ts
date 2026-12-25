/**
 * The VS Code calls activation needs that the `*Like` seams do not cover.
 * `extension.ts` implements it, so no module here imports `vscode`.
 */
import type { Logger } from "../logging.js";
import type { DisposableLike, ExtensionContextLike } from "../vscode-shim.js";
import type { SearchPreview } from "./deps.js";

export interface EditorHost {
  themeIcon(id: string): unknown;
  /** Parse, then open: resolves false when the system declines. */
  openExternal(url: string): PromiseLike<boolean>;
  /** Open the string exactly as given, without `Uri.parse` re-encoding it. */
  openExternalRaw(url: string): PromiseLike<boolean>;
  /** Strict: throws on a string with no scheme. */
  parseUri(text: string): { scheme: string; authority: string; fsPath: string };
  fileUri(path: string): unknown;
  showSaveDialog(
    defaultPath: string,
    filters: Record<string, string[]>,
  ): PromiseLike<{ scheme: string; fsPath: string } | undefined>;
  createTerminal(options: { name: string; cwd?: string }): {
    sendText(text: string, addNewLine: boolean): void;
    show(): void;
  };
  writeClipboard(text: string): Promise<void>;
  selectionOffsets(): { start: number; end: number } | undefined;
  wordAtCursor(): string | undefined;
  readonlyJsonOpener(
    ctx: { subscriptions: DisposableLike[] },
    maxDocs?: number,
    log?: Logger,
  ): (title: string, content: string, as?: "source") => Promise<void>;
  sourceOpener(): (item: { url?: string }) => Promise<void>;
  proofSaver(): (defaultName: string, content: string) => Promise<{ fsPath: string } | undefined>;
  untitledOpener(): (opts: { fileName: string; content: string }) => Promise<() => string>;
  diffOpener(ctx: {
    subscriptions: DisposableLike[];
  }): (opts: { title: string; left: string; right: string; fileName: string }) => Promise<void>;
  searchPreview(ctx: ExtensionContextLike, log: Logger): SearchPreview;
}
