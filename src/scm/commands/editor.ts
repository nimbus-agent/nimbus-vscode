// Generate Tests and Generate Docstrings: the editor's code in, a buffer or a diff out.

import { clampContext, QUICK_ASK_MAX_CONTEXT_CHARS, redactPath } from "../../quick-ask.js";
import {
  buildDocstringsPrompt,
  buildTestsPrompt,
  deriveTestFileName,
  extractCode,
  isWholeFileRewrite,
  spliceSelection,
} from "../generate.js";
import { editorContextMeta } from "./collected.js";
import { requireClient, type ScmCommandDeps, type ScmSend } from "./deps.js";

// What the two editor-context commands (Generate Tests/Docstrings) read from
// the active editor before sending anything.
interface EditorCodeContext {
  code: string;
  truncated: boolean;
  fullText: string;
  fileName: string;
  languageId: string;
  hasSelection: boolean;
  // Captured by readEditorContext (t0), not by the caller after the agent call
  // (t1): agentInvoke is uncancellable and can run for seconds, during which
  // the user can move the cursor, change the selection, or switch files.
  // Reading offsets afterwards would risk splicing a stale (or altogether
  // different-document) range into this fullText.
  selectionOffsets: { start: number; end: number } | undefined;
}

// Selection when there is one, whole file otherwise — the same rule Quick Ask
// uses. Paths we add are always redacted to a basename.
function readEditorContext(deps: ScmCommandDeps): EditorCodeContext | undefined {
  const editor = deps.window.activeTextEditor;
  if (editor === undefined) {
    void deps.window.showErrorMessage("Nimbus: open a file first.");
    return undefined;
  }
  const selectionText = editor.selection.isEmpty ? "" : editor.document.getText(editor.selection);
  const hasSelection = selectionText.trim().length > 0;
  const fullText = editor.document.getText();
  const { code, truncated } = clampContext(
    hasSelection ? selectionText : fullText,
    QUICK_ASK_MAX_CONTEXT_CHARS,
  );
  if (truncated) {
    void deps.window.showWarningMessage(
      `Nimbus: context truncated to ${QUICK_ASK_MAX_CONTEXT_CHARS} characters.`,
    );
  }
  return {
    code,
    truncated,
    fullText,
    fileName: editor.document.fileName,
    languageId: editor.document.languageId,
    hasSelection,
    selectionOffsets: hasSelection ? deps.selectionOffsets() : undefined,
  };
}

// Generate Tests and Generate Docstrings send the same thing — the editor's
// code, under the same manifest — and differ only in the instruction and in
// what they do with the reply. Undefined when there was nothing to send, or
// no reply came back (each case already reported to the user).
async function generateFromEditor(
  deps: ScmCommandDeps,
  invoke: ScmSend,
  buildPrompt: typeof buildTestsPrompt,
  progressTitle: string,
  action: string,
): Promise<{ ctx: EditorCodeContext; reply: string } | undefined> {
  const ctx = readEditorContext(deps);
  if (ctx === undefined) return undefined;
  const client = requireClient(deps);
  if (client === undefined) return undefined;
  const prompt = buildPrompt({
    code: ctx.code,
    filePath: redactPath(ctx.fileName),
    languageId: ctx.languageId,
    ...(ctx.truncated ? { truncated: true } : {}),
  });
  const reply = await invoke(client, prompt, progressTitle, editorContextMeta(ctx, action));
  return reply === undefined ? undefined : { ctx, reply };
}

export async function generateTests(deps: ScmCommandDeps, invoke: ScmSend): Promise<void> {
  const generated = await generateFromEditor(
    deps,
    invoke,
    buildTestsPrompt,
    "Nimbus: generating tests…",
    "Generate Tests",
  );
  if (generated === undefined) return;
  // Untitled: nothing touches disk, and Save presents a location picker.
  await deps.openUntitled({
    fileName: deriveTestFileName(generated.ctx.fileName),
    content: extractCode(generated.reply),
  });
}

/** The file as the docstrings reply would leave it. */
function annotated(deps: ScmCommandDeps, ctx: EditorCodeContext, rewritten: string): string {
  const offsets = ctx.selectionOffsets;
  if (offsets === undefined) return rewritten;
  // A whole-file reply to a selection prompt must not be spliced — that would
  // duplicate everything around the selection. Diff whole-file instead, which
  // is what the reply actually is.
  if (isWholeFileRewrite(rewritten, ctx.fullText, offsets.start, offsets.end)) {
    deps.log.debug("scm: docstrings reply looks whole-file; diffing without splicing");
    return rewritten;
  }
  // A selection rewrite is spliced back into the full document, so the diff
  // shows only the annotated region rather than a whole-file mismatch.
  return spliceSelection(ctx.fullText, offsets.start, offsets.end, rewritten);
}

export async function generateDocstrings(deps: ScmCommandDeps, invoke: ScmSend): Promise<void> {
  const generated = await generateFromEditor(
    deps,
    invoke,
    buildDocstringsPrompt,
    "Nimbus: generating docstrings…",
    "Generate Docstrings",
  );
  if (generated === undefined) return;
  const { ctx, reply } = generated;
  const rewritten = extractCode(reply);
  // Without offsets we cannot splice honestly, so fall back to a read-only tab
  // rather than showing a misleading diff.
  if (ctx.hasSelection && ctx.selectionOffsets === undefined) {
    await deps.openReadonly("Nimbus docstrings.md", rewritten, "source");
    return;
  }
  await deps.openDiff({
    title: `${redactPath(ctx.fileName)} ↔ Nimbus docstrings`,
    left: ctx.fullText,
    right: annotated(deps, ctx, rewritten),
    fileName: redactPath(ctx.fileName),
  });
}
