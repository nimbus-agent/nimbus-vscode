import * as vscode from "vscode";

import { errMsg, type Logger } from "../logging.js";
import { uniqueScheme } from "../unique-scheme.js";
import { HOVER_COMMANDS } from "./card.js";
import type { RevealResult, StepPresenter } from "./walk-controller.js";

// The review walkthrough's only vscode glue — mirrors real-hover.ts. The logic
// (order, the active step, what the card says) lives in walk-controller.ts and
// card.ts, which are pure; this file draws the step and the hover.

// At most this many thread documents are kept; the oldest is dropped first.
const MAX_DOCS = 10;

export function createStepPresenter(log: Logger): StepPresenter & { dispose(): void } {
  const decoration = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor("editor.rangeHighlightBackground"),
    overviewRulerColor: new vscode.ThemeColor("editorOverviewRuler.infoForeground"),
  });
  let decorated: vscode.TextEditor | undefined;

  const undecorate = (): void => {
    const editor = decorated;
    decorated = undefined;
    if (editor === undefined) return;
    try {
      editor.setDecorations(decoration, []);
    } catch (e) {
      // An editor VS Code already disposed; its decoration went with it.
      log.debug(`Your branch: clearing the step decoration failed: ${errMsg(e)}`);
    }
  };

  // A hidden or closed editor is disposed, and its decoration with it: forget
  // it, so the next step does not reach into a dead editor.
  const visibleSub = vscode.window.onDidChangeVisibleTextEditors((editors) => {
    if (decorated !== undefined && !editors.includes(decorated)) decorated = undefined;
  });

  // Thread documents: their own scheme and map, built like
  // createReadonlyJsonOpener. Keyed on the sequence number, never the title,
  // which is not URI-safe (`?` and `#` truncate a parsed path).
  const scheme = uniqueScheme("nimbus-review");
  const docs = new Map<string, string>();
  let seq = 0;
  let registration: vscode.Disposable | undefined;
  const provider: vscode.TextDocumentContentProvider = {
    provideTextDocumentContent: (uri) => docs.get(uri.path.split("/")[1] ?? "") ?? "",
  };

  return {
    reveal: async (absPath, line): Promise<RevealResult> => {
      undecorate();
      let editor: vscode.TextEditor;
      try {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(absPath));
        editor = await vscode.window.showTextDocument(doc, { preview: true });
      } catch (e) {
        log.debug(`Your branch: couldn't open a review comment's file: ${errMsg(e)}`);
        return { missing: true };
      }
      const doc = editor.document;
      const target = Math.min(Math.max(line, 1), Math.max(doc.lineCount, 1));
      const line0 = target - 1;
      const range = doc.lineAt(line0).range;
      editor.selection = new vscode.Selection(range.start, range.end);
      editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
      editor.setDecorations(decoration, [range]);
      decorated = editor;
      return { line0, clamped: target !== line, dirty: doc.isDirty };
    },
    showHover: async () => {
      try {
        await vscode.commands.executeCommand("editor.action.showHover");
      } catch (e) {
        log.debug(`Your branch: showHover failed: ${errMsg(e)}`);
      }
    },
    showDocument: async (title, content) => {
      if (registration === undefined) {
        registration = vscode.workspace.registerTextDocumentContentProvider(scheme, provider);
      }
      seq += 1;
      docs.set(String(seq), content);
      while (docs.size > MAX_DOCS) {
        const oldest = docs.keys().next().value;
        if (oldest === undefined) break;
        docs.delete(oldest);
      }
      // The title rides in the URI only to name the tab (and its `.txt` picks
      // plain text, so no markdown link provider runs over reviewer text).
      // A failure is logged, not thrown: the Quick Pick still follows.
      try {
        const doc = await vscode.workspace.openTextDocument(
          vscode.Uri.parse(`${scheme}:/${seq}/${title}`),
        );
        await vscode.window.showTextDocument(doc, { preview: true });
      } catch (e) {
        log.debug(`Your branch: couldn't show the review thread: ${errMsg(e)}`);
      }
    },
    clear: undecorate,
    dispose: () => {
      undecorate();
      decoration.dispose();
      visibleSub.dispose();
      registration?.dispose();
      registration = undefined;
    },
  };
}

// `file` only, like the blame hover: a review comment anchors in the checkout.
const SELECTOR: vscode.DocumentSelector = { scheme: "file" };

/**
 * The review card. Two parts, because one MarkdownString has one trust level:
 * everything a reviewer wrote goes into an UNTRUSTED part through appendText,
 * so it can never become a link or markup; the actions part holds only links
 * built from constants plus a thread key, and is trusted for exactly the
 * walkthrough's commands.
 */
export function registerBranchHover(
  card: (absPath: string, line0: number) => { text: string[]; actions: string } | undefined,
): vscode.Disposable {
  return vscode.languages.registerHoverProvider(SELECTOR, {
    provideHover: (document, position) => {
      const c = card(document.uri.fsPath, position.line);
      if (c === undefined) return undefined;
      const untrusted = new vscode.MarkdownString();
      untrusted.isTrusted = false;
      untrusted.supportHtml = false;
      for (const line of c.text) {
        untrusted.appendText(line);
        untrusted.appendMarkdown("\n\n");
      }
      const actions = new vscode.MarkdownString(c.actions);
      actions.isTrusted = { enabledCommands: [...HOVER_COMMANDS] };
      actions.supportHtml = false;
      return new vscode.Hover([untrusted, actions]);
    },
  });
}
