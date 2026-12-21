import { basename } from "node:path";

// Pure: which file *Verify a Share File* reads. An Explorer or editor-menu
// argument when it is a `file:` URI; with no argument, the active editor's
// `file:` document; anything else, none. Dirty from the open documents. No `vscode`.

type EditorLike = { document: { fileName: string; uri: { scheme: string } } };
type DocLike = { uri: { fsPath: string; scheme: string }; isDirty: boolean };

function isFileUri(v: unknown): v is { scheme: "file"; fsPath: string } {
  if (typeof v !== "object" || v === null) return false;
  const r = v as { scheme?: unknown; fsPath?: unknown };
  return r.scheme === "file" && typeof r.fsPath === "string" && r.fsPath !== "";
}

export function shareFileFromArg(
  arg: unknown,
  editor: EditorLike | undefined,
  docs: readonly DocLike[],
): { path: string; name: string; dirty: boolean } | undefined {
  let path: string | undefined;
  if (arg !== undefined) {
    if (!isFileUri(arg)) return undefined;
    path = arg.fsPath;
  } else if (editor !== undefined && editor.document.uri.scheme === "file") {
    path = editor.document.fileName;
  }
  if (path === undefined) return undefined;
  const dirty = docs.some((d) => d.uri.scheme === "file" && d.uri.fsPath === path && d.isDirty);
  return { path, name: basename(path.replaceAll("\\", "/")), dirty };
}
