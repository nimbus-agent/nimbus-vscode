import * as vscode from "vscode";

import type { StreamWriter } from "./quick-ask-stream.js";
import { uniqueScheme } from "./unique-scheme.js";
import type { DisposableLike } from "./vscode-shim.js";

// Read-only tabs whose text grows while an answer streams in: a content
// provider for one virtual scheme that fires `onDidChange` as text arrives.
// The only file behind Quick Ask's reply tab that touches `vscode`.

/** At most one refresh of a growing tab per this many milliseconds. */
const REFRESH_MS = 100;
/** Retained documents; the oldest is dropped first, as createReadonlyJsonOpener does. */
const MAX_DOCS = 50;

export interface StreamDocs extends DisposableLike {
  writerFor(title: string): StreamWriter;
}

export function createStreamDocs(): StreamDocs {
  const scheme = uniqueScheme("nimbus-stream");
  // Keyed on the sequence number, never the title: a title holding "?" or "#"
  // comes back truncated in `uri.path` (see createReadonlyJsonOpener), and the
  // tab would render empty. The title rides in the URI only to name the tab.
  const docs = new Map<string, string>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const changed = new vscode.EventEmitter<vscode.Uri>();
  let registration: DisposableLike | undefined;
  let seq = 0;

  const provider: vscode.TextDocumentContentProvider = {
    onDidChange: changed.event,
    provideTextDocumentContent: (uri) => docs.get(uri.path.split("/")[1] ?? "") ?? "",
  };

  const store = (key: string, text: string): void => {
    docs.set(key, text);
    while (docs.size > MAX_DOCS) {
      const oldest = docs.keys().next().value;
      if (oldest === undefined) break;
      docs.delete(oldest);
    }
  };

  const writerFor = (title: string): StreamWriter => {
    if (registration === undefined) {
      registration = vscode.workspace.registerTextDocumentContentProvider(scheme, provider);
    }
    seq += 1;
    const key = String(seq);
    const uri = vscode.Uri.from({ scheme, path: `/${key}/${title}` });
    let text = "";
    let opening: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending = false;

    const fireNow = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timers.delete(timer);
        timer = undefined;
      }
      pending = false;
      changed.fire(uri);
    };
    const schedule = (): void => {
      pending = true;
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        if (timer !== undefined) timers.delete(timer);
        timer = undefined;
        if (pending) fireNow();
      }, REFRESH_MS);
      timers.add(timer);
    };

    const show = async (doc: vscode.TextDocument): Promise<void> => {
      await vscode.window.showTextDocument(doc, {
        viewColumn: vscode.ViewColumn.Beside,
        preserveFocus: true,
        preview: false,
      });
    };

    const open = (initial: string): Promise<void> => {
      // One opening for the life of the writer: a second call shares it.
      if (opening !== undefined) return opening;
      text = initial;
      store(key, text);
      opening = (async () => {
        const doc = await vscode.workspace.openTextDocument(uri);
        await show(doc);
      })();
      return opening;
    };

    return {
      open,
      append: (more) => {
        text += more;
        store(key, text);
        schedule();
      },
      replace: async (whole) => {
        if (opening === undefined) {
          await open(whole);
          return;
        }
        text = whole;
        store(key, text);
        await opening;
        fireNow();
        // A tab closed mid-stream comes back with the final text.
        await show(await vscode.workspace.openTextDocument(uri));
      },
      flush: async () => {
        if (opening === undefined) return;
        await opening;
        if (pending) fireNow();
      },
      isOpen: () => opening !== undefined,
    };
  };

  return {
    writerFor,
    dispose: () => {
      for (const t of timers) clearTimeout(t);
      timers.clear();
      registration?.dispose();
      registration = undefined;
      changed.dispose();
      docs.clear();
    },
  };
}
