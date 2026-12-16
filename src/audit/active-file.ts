import type { ActiveFile } from "./commands.js";

/**
 * The active editor's document as a "Calls mentioning this file" scope, or
 * `undefined` unless it is a `file:` document strictly inside `root` (workspace
 * folder 0). Pure string work, so it behaves the same on every platform:
 * separators are normalised to `/`, containment needs a real path boundary
 * (a prefix sibling like `proj2` is not inside `proj`), and the comparison is
 * case-insensitive only when the file system is (win32, darwin). A relative
 * path that is empty or climbs with `..` is refused.
 */
export function activeFileIn(
  root: string | undefined,
  doc: { fileName: string; uri: { scheme: string } },
  caseInsensitive: boolean,
): ActiveFile | undefined {
  if (root === undefined || doc.uri.scheme !== "file") return undefined;
  const slashed = root.replaceAll("\\", "/");
  let baseEnd = slashed.length;
  while (baseEnd > 0 && slashed[baseEnd - 1] === "/") baseEnd -= 1;
  const base = slashed.slice(0, baseEnd);
  const absolute = doc.fileName.replaceAll("\\", "/");
  const head = `${base}/`;
  const prefix = absolute.slice(0, head.length);
  const same = caseInsensitive ? prefix.toLowerCase() === head.toLowerCase() : prefix === head;
  if (!same) return undefined;
  const relative = absolute.slice(head.length);
  if (relative === "" || relative.split("/").includes("..")) return undefined;
  return {
    relative,
    absolute: doc.fileName,
    basename: relative.slice(relative.lastIndexOf("/") + 1),
  };
}
