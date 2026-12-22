import {
  enclosingFunction,
  type FunctionCandidate,
  parseLensArg,
  rematch,
  wholeLines,
} from "./symbols.js";

/**
 * The two ways a function reaches Ask: a lens click, and *Attach Enclosing
 * Function to Ask*. Both end in the same `selection` attachment *Attach
 * Selection to Ask* produces, via `attach` — activation/attach-commands.ts shares
 * one helper between all three, so path and line base cannot drift.
 */
export interface FunctionAttachDeps {
  /** The document's function candidates as they are NOW (collectCandidates already applied). */
  candidates(path: string): Promise<readonly FunctionCandidate[]>;
  /** The live buffer (unsaved edits included); rejects when the file cannot be read. */
  readText(path: string): Promise<string>;
  activeEditor(): { path: string; scheme: string; line: number; text: string } | undefined;
  /** Zero-based lines; the attachment adds one. */
  attach(path: string, startLine: number, endLine: number, text: string): void;
  showError(message: string): void;
}

export const MESSAGES = {
  unreadable: "Nimbus: that file can no longer be read.",
  gone: "Nimbus: that function is no longer in this file.",
  empty: "Nimbus: that function is empty.",
  noEditor: "Nimbus: open a file first.",
  notOnDisk: "Nimbus: only files on disk can be attached this way.",
  notInFunction: "Nimbus: the cursor is not inside a function.",
  changed: "Nimbus: the file changed while finding the function. Try again.",
} as const;

export function createFunctionAttachCommands(deps: FunctionAttachDeps): {
  attachFromLens(arg: unknown): Promise<void>;
  attachEnclosing(): Promise<void>;
} {
  const finish = (path: string, fn: FunctionCandidate, text: string): void => {
    const body = wholeLines(text, fn.startLine, fn.endLine);
    if (body.trim().length === 0) {
      deps.showError(MESSAGES.empty);
      return;
    }
    deps.attach(path, fn.startLine, fn.endLine, body);
  };

  return {
    async attachFromLens(arg: unknown): Promise<void> {
      const recorded = parseLensArg(arg);
      // Registered commands are callable by any extension; a user never
      // produces a malformed argument, so there is nobody to tell.
      if (recorded === undefined) return;
      // Read FIRST: a deleted file also has no symbols, and "no longer in this
      // file" would misdescribe it.
      let text: string;
      try {
        text = await deps.readText(recorded.path);
      } catch {
        deps.showError(MESSAGES.unreadable);
        return;
      }
      const candidates = await deps.candidates(recorded.path);
      // The symbols describe the document as it was when the provider ran, and
      // the public command carries no version to tie them to `text`. An edit
      // landing during that await would have these ranges slice the old text
      // — another function's lines. Same text before and after: consistent.
      let after: string;
      try {
        after = await deps.readText(recorded.path);
      } catch {
        deps.showError(MESSAGES.unreadable);
        return;
      }
      if (after !== text) {
        deps.showError(MESSAGES.changed);
        return;
      }
      const fn = rematch(candidates, recorded);
      if (fn === undefined) {
        deps.showError(MESSAGES.gone);
        return;
      }
      finish(recorded.path, fn, text);
    },

    async attachEnclosing(): Promise<void> {
      const editor = deps.activeEditor();
      if (editor === undefined) {
        deps.showError(MESSAGES.noEditor);
        return;
      }
      if (editor.scheme !== "file") {
        deps.showError(MESSAGES.notOnDisk);
        return;
      }
      const candidates = await deps.candidates(editor.path);
      // See attachFromLens: ranges from after an edit must not slice the text
      // from before it. Re-read by PATH, not through the active editor —
      // switching tabs during the lookup changes nothing about this file.
      let after: string;
      try {
        after = await deps.readText(editor.path);
      } catch {
        deps.showError(MESSAGES.unreadable);
        return;
      }
      if (after !== editor.text) {
        deps.showError(MESSAGES.changed);
        return;
      }
      const fn = enclosingFunction(candidates, editor.line);
      if (fn === undefined) {
        deps.showError(MESSAGES.notInFunction);
        return;
      }
      finish(editor.path, fn, editor.text);
    },
  };
}
