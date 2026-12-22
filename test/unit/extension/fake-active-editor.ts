// The active text editor a test seeds: its text, cursor, selection and document identity.
import type { TextEditorLike } from "../../../src/vscode-shim.js";

export interface ActiveEditorSeed {
  text: string;
  empty?: boolean;
  selectionText?: string;
  fileName?: string;
  languageId?: string;
  /** Zero-based cursor line, as VS Code reports it. Defaults to 0. */
  line?: number;
  /** Zero-based cursor column. Defaults to 0. */
  character?: number;
  /** Zero-based selection range endpoints. Default to `line` when omitted. */
  startLine?: number;
  endLine?: number;
  /** Zero-based selection columns. Start defaults to 0; end defaults to past
   *  the end of its line, which clamps to the line end. */
  startCharacter?: number;
  endCharacter?: number;
  /** document.uri.scheme. Defaults to "file"; set to e.g. "untitled" or a
   *  virtual scheme to exercise the brief commands' real-file filter. */
  scheme?: string;
}

export function fakeActiveEditor(seed: ActiveEditorSeed | undefined): TextEditorLike | undefined {
  if (seed === undefined) return undefined;
  return {
    selection: {
      isEmpty: seed.empty ?? false,
      active: { line: seed.line ?? 0, character: seed.character ?? 0 },
      start: { line: seed.startLine ?? seed.line ?? 0, character: seed.startCharacter ?? 0 },
      end: {
        line: seed.endLine ?? seed.line ?? 0,
        character: seed.endCharacter ?? 1_000_000,
      },
    },
    document: {
      getText: (range?: unknown) =>
        range === undefined ? (seed.text ?? "") : (seed.selectionText ?? seed.text ?? ""),
      fileName: seed.fileName ?? "untitled",
      languageId: seed.languageId ?? "plaintext",
      uri: { scheme: seed.scheme ?? "file" },
      // Zero-based, like VS Code; a line past the text is empty.
      lineAt: (line: number) => ({ text: (seed.text ?? "").split("\n")[line] ?? "" }),
    },
  } as TextEditorLike;
}
