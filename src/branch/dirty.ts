import { sameFile } from "../briefs/params.js";
import type { TextDocumentLike } from "../vscode-shim.js";
import { safeRepoPath } from "./safety.js";

// Whether the file a review thread names has unsaved edits in an open buffer.
// Reads only what the editor already holds, never the disk; a virtual
// document (git:, a diff side) at the same path is not the user's buffer.
export function isFileDirty(
  docs: readonly TextDocumentLike[],
  repoRoot: string,
  path: string,
): boolean {
  const abs = safeRepoPath(repoRoot, path);
  if (abs === undefined) return false;
  return docs.some((d) => d.isDirty && d.uri.scheme === "file" && sameFile(d.uri.fsPath, abs));
}
