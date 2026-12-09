import { parseProblemTarget } from "./protocol.js";

// A Problems row in the context panel, clicked: put the cursor on that
// diagnostic and open the lightbulb, where the Nimbus diagnostic actions sit
// beside every other provider's. Pure over injected deps; real-context-view.ts
// supplies the vscode side.
//
// Reaches no Gateway and no model: it moves a cursor and opens a menu. Any
// model call starts only when the user picks a gated action from that menu.

export interface ProblemEditorLike {
  readonly scheme: string;
  readonly fileName: string;
  readonly lineCount: number;
  lineLength(line: number): number;
  /**
   * Give the editor keyboard focus. The click that got here left focus in the
   * webview, and the lightbulb opens on the FOCUSED editor.
   */
  focus(): Promise<void>;
  /** Select the position and reveal it. */
  select(line: number, character: number): void;
}

export interface GoToProblemDeps {
  activeEditor(): ProblemEditorLike | undefined;
  /** Workspace-relative, the projection the panel rendered the row with. */
  relativeRef(fileName: string): string;
  quickFix(): Thenable<unknown>;
  log: { debug(m: string): void };
}

export async function goToProblem(arg: unknown, deps: GoToProblemDeps): Promise<void> {
  const target = parseProblemTarget(arg);
  if (target === undefined) {
    deps.log.debug("context panel: go to problem ignored an invalid target");
    return;
  }
  const editor = deps.activeEditor();
  if (editor === undefined) {
    deps.log.debug("context panel: go to problem found no active editor");
    return;
  }
  // The panel only describes `file` documents (buildSnapshot drops the rest),
  // and relativeRef falls back to a basename, so an untitled buffer could
  // otherwise match a row about a real file of the same name.
  if (editor.scheme !== "file") {
    deps.log.debug("context panel: go to problem skipped a non-file editor");
    return;
  }
  // The row describes the file that was active when the panel rendered. If the
  // user has since moved to another one, there is nothing here to go to.
  if (deps.relativeRef(editor.fileName) !== target.ref) {
    deps.log.debug("context panel: go to problem skipped — the active file changed");
    return;
  }
  // The row's position is from the last render; edits since can leave it past
  // the end. Clamp rather than throw — the lightbulb then opens near the spot.
  const line = Math.min(target.line, Math.max(0, editor.lineCount - 1));
  const character = Math.min(target.character, editor.lineLength(line));
  await editor.focus();
  editor.select(line, character);
  await deps.quickFix();
}
