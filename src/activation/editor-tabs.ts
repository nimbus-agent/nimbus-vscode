/**
 * The tabs and dialogs the extension opens: read-only documents, untitled
 * drafts, diffs, a source link and a Save dialog. Each takes the slice of the
 * VS Code API it calls.
 */
import { previewSafe } from "../markdown-text.js";
import { uniqueScheme } from "../unique-scheme.js";
import type { DisposableLike } from "../vscode-shim.js";

interface ContentProvider<U> {
  provideTextDocumentContent(uri: U): string;
}

/** The virtual-document half of the API that the two content openers share. */
export interface VirtualDocumentsApi<U, D> {
  readonly Uri: { from(parts: { scheme: string; path: string }): U };
  readonly workspace: {
    registerTextDocumentContentProvider(
      scheme: string,
      provider: ContentProvider<U>,
    ): DisposableLike;
    openTextDocument(uri: U): PromiseLike<D>;
  };
}

// Opens read-only JSON in an editor tab via a custom-scheme content provider.
// The provider is registered lazily on first use; each call gets a unique URI
// so VS Code re-resolves the content. The `.json` path extension drives syntax
// highlighting.
//
// A Markdown report opens as VS Code's rendered preview. `"source"` keeps the
// exact text instead: what is about to be sent or approved, and text to copy.
export function readonlyJsonOpener<U extends { path: string }, D>(
  api: VirtualDocumentsApi<U, D> & {
    readonly window: {
      showTextDocument(doc: D, options: { preview: boolean }): PromiseLike<unknown>;
    };
    readonly commands: {
      executeCommand(command: string, ...args: unknown[]): PromiseLike<unknown>;
    };
  },
  ctx: { subscriptions: DisposableLike[] },
  // Bound retained content so a long session of opening entries can't grow the
  // map without limit (Map preserves insertion order → oldest evicts first).
  // Callers that render large payloads (the egress preview) pass a small bound:
  // a full outbound prompt is among the biggest strings this extension builds,
  // and 50 of them would sit in memory for the whole session.
  maxDocs = 50,
): (title: string, content: string, as?: "source") => Promise<void> {
  const scheme = uniqueScheme("nimbus-audit");
  const docs = new Map<string, string>();
  let seq = 0;
  let registered = false;
  // Keyed on the sequence number, NOT the title. The title is decorative — it
  // names the tab — and is not URI-safe: `Uri.parse` reads `?` as the start of
  // the query and `#` as the fragment, so a title containing either comes back
  // TRUNCATED in `uri.path`, the lookup misses, and the tab renders silently
  // EMPTY. Three brief titles end in "?" ("Why is this here?"), which is how
  // this surfaced — in a real window, because the test stub's Uri.parse does not
  // split the query and so cannot reproduce it. The sequence number is always
  // the first path segment and survives both delimiters.
  const provider: ContentProvider<U> = {
    provideTextDocumentContent: (uri) => docs.get(uri.path.split("/")[1] ?? "") ?? "",
  };
  const publish = (title: string, content: string): U => {
    if (!registered) {
      ctx.subscriptions.push(api.workspace.registerTextDocumentContentProvider(scheme, provider));
      registered = true;
    }
    seq += 1;
    // The title still rides in the URI so VS Code names the tab and infers the
    // language from the `.md` suffix; only the lookup key is the sequence, so a
    // path that does reach the provider truncated still resolves.
    const path = `/${seq}/${title}`;
    docs.set(String(seq), content);
    while (docs.size > maxDocs) {
      const oldest = docs.keys().next().value;
      if (oldest === undefined) break;
      docs.delete(oldest);
    }
    // Uri.from, never Uri.parse: parsing reads a "?" or "#" in the title as
    // the query or fragment, which cut the tab's name there and dropped its
    // `.md`, so every brief whose label ends in "?" opened as plain text.
    return api.Uri.from({ scheme, path });
  };
  return async (title, content, as) => {
    if (as !== "source" && title.endsWith(".md")) {
      try {
        const uri = publish(title, previewSafe(content));
        // Locked: an unlocked preview follows the active Markdown editor, and would then render
        // the exact outbound text opened as source, remote images included.
        await api.commands.executeCommand("markdown.showPreview", uri, undefined, { locked: true });
        return;
      } catch {
        // The built-in Markdown extension is off: show the source, as it was written.
      }
    }
    const doc = await api.workspace.openTextDocument(publish(title, content));
    await api.window.showTextDocument(doc, { preview: true });
  };
}

// Opens an untitled document with the given name, beside the active editor. The
// `untitled:` URI carries the file name (so the tab is named and syntax-
// highlighted); the buffer is unsaved, so nothing touches disk until the user
// saves and picks a location.
//
// `deriveTestFileName` is deterministic, so running this command twice on the
// same source file would otherwise reuse the exact same `untitled:` URI — VS
// Code identifies untitled documents by URI, so the second call would resolve
// to the SAME document and prepend onto whatever is already there (the first
// output, or the user's own edits) instead of opening a fresh tab. A per-
// invocation counter (mirroring readonlyJsonOpener/diffOpener) keeps every
// call's URI unique; the trailing basename is still exactly `fileName`, so the
// tab's displayed name and syntax highlighting are unaffected.
export function untitledOpener<U, D extends { getText(): string }, C, P>(api: {
  readonly Uri: { parse(value: string): U };
  readonly Position: new (line: number, character: number) => P;
  readonly ViewColumn: { readonly Beside: C };
  readonly workspace: { openTextDocument(uri: U): PromiseLike<D> };
  readonly window: {
    showTextDocument(
      doc: D,
      column: C,
    ): PromiseLike<{
      edit(
        callback: (builder: { insert(at: P, text: string): void }) => void,
      ): PromiseLike<boolean>;
    }>;
  };
}): (opts: { fileName: string; content: string }) => Promise<() => string> {
  let seq = 0;
  return async ({ fileName, content }) => {
    seq += 1;
    const doc = await api.workspace.openTextDocument(api.Uri.parse(`untitled:${seq}/${fileName}`));
    const editor = await api.window.showTextDocument(doc, api.ViewColumn.Beside);
    await editor.edit((edit) => {
      edit.insert(new api.Position(0, 0), content);
    });
    // Read later, when the user acts on the buffer: it is theirs to edit by then.
    return () => doc.getText();
  };
}

// Opens a side-by-side diff between two in-memory texts via a virtual
// read-only scheme, so the extension never applies an edit itself — any merge
// is the user's own action in the diff editor.
//
// Both virtual URIs end in the source's basename, so VS Code infers the
// language from the extension natively — no setTextDocumentLanguage call, and
// no language-change events fired at other extensions.
export function diffOpener<U extends { path: string }, D>(
  api: VirtualDocumentsApi<U, D> & {
    readonly commands: {
      executeCommand(command: string, ...args: unknown[]): PromiseLike<unknown>;
    };
  },
  ctx: { subscriptions: DisposableLike[] },
): (opts: { title: string; left: string; right: string; fileName: string }) => Promise<void> {
  // Only one of these exists today, but the collision above is a property of
  // the pattern, not of that one call site.
  const scheme = uniqueScheme("nimbus-diff");
  const MAX_DOCS = 20;
  const docs = new Map<string, string>();
  let seq = 0;
  let registered = false;
  // Keyed on "<seq>/<side>", NOT the full path. The trailing basename is
  // decorative — it drives syntax highlighting — and is not URI-safe: Uri.parse
  // reads `?` as the query delimiter and `#` as the fragment, so a name
  // carrying either comes back TRUNCATED in uri.path, the lookup misses, and
  // the pane renders silently EMPTY. Two segments rather than one because this
  // opener stores two documents per sequence. Same defect that emptied the
  // read-only tab for the brief titles ending in "?" — see issue #83.
  const key = (path: string): string => path.split("/").slice(1, 3).join("/");
  const provider: ContentProvider<U> = {
    provideTextDocumentContent: (uri) => docs.get(key(uri.path)) ?? "",
  };
  return async ({ title, left, right, fileName }) => {
    if (!registered) {
      ctx.subscriptions.push(api.workspace.registerTextDocumentContentProvider(scheme, provider));
      registered = true;
    }
    seq += 1;
    // The trailing basename is what drives syntax highlighting.
    const leftPath = `/${seq}/original/${fileName}`;
    const rightPath = `/${seq}/nimbus/${fileName}`;
    docs.set(key(leftPath), left);
    docs.set(key(rightPath), right);
    while (docs.size > MAX_DOCS) {
      const oldest = docs.keys().next().value;
      if (oldest === undefined) break;
      docs.delete(oldest);
    }
    const leftUri = api.Uri.from({ scheme, path: leftPath });
    const rightUri = api.Uri.from({ scheme, path: rightPath });
    await api.commands.executeCommand("vscode.diff", leftUri, rightUri, title);
  };
}

export function sourceOpener<U extends { scheme: string }>(api: {
  readonly Uri: { parse(value: string): U; file(path: string): U };
  readonly commands: { executeCommand(command: string, uri: U): PromiseLike<unknown> };
  readonly env: { openExternal(uri: U): PromiseLike<boolean> };
}): (item: { url?: string }) => Promise<void> {
  return async (item) => {
    const url = item.url;
    if (url === undefined || url.length === 0) return;
    // A Windows drive path (C:\...) is NOT a URI scheme — `C:` would otherwise
    // parse as scheme "c". Treat it, and any bare path, as a file Uri; only a
    // real >=2-char scheme (http/https/file/mailto/...) goes through Uri.parse.
    const isWindowsDrivePath = /^[a-zA-Z]:[\\/]/.test(url);
    const uri =
      !isWindowsDrivePath && /^[a-z][a-z0-9+.-]+:/i.test(url)
        ? api.Uri.parse(url)
        : api.Uri.file(url);
    if (uri.scheme === "file") {
      await api.commands.executeCommand("vscode.open", uri);
    } else {
      // openExternal resolves `false` (it does not throw) when the OS handler
      // declines; surface that through the command's catch -> warning path.
      const ok = await api.env.openExternal(uri);
      if (!ok) throw new Error("the system declined to open this URL");
    }
  };
}

// Save a JSON document to disk via a native Save dialog; returns the chosen Uri
// (with fsPath) or undefined when cancelled.
export function proofSaver<U extends { fsPath: string }>(api: {
  readonly Uri: { joinPath(base: U, ...segments: string[]): U };
  readonly window: {
    showSaveDialog(options: {
      filters: Record<string, string[]>;
      defaultUri?: U;
    }): PromiseLike<U | undefined>;
  };
  readonly workspace: {
    readonly workspaceFolders: ReadonlyArray<{ readonly uri: U }> | undefined;
    readonly fs: { writeFile(uri: U, content: Uint8Array): PromiseLike<void> };
  };
}): (defaultName: string, content: string) => Promise<{ fsPath: string } | undefined> {
  return async (defaultName, content) => {
    const folder = api.workspace.workspaceFolders?.[0]?.uri;
    // showSaveDialog wants an absolute defaultUri; with no workspace folder we
    // have no absolute base, so omit it and let the dialog pick its own default
    // rather than passing a relative path.
    const options: { filters: Record<string, string[]>; defaultUri?: U } = {
      // Keyed off the artifact's own extension: proofs are .html, raw exports .json.
      filters: defaultName.endsWith(".html")
        ? { HTML: ["html"], JSON: ["json"] }
        : { JSON: ["json"] },
    };
    if (folder !== undefined) options.defaultUri = api.Uri.joinPath(folder, defaultName);
    const target = await api.window.showSaveDialog(options);
    if (target === undefined) return undefined;
    await api.workspace.fs.writeFile(target, new TextEncoder().encode(content));
    return target;
  };
}
