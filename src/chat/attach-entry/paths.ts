// Path questions about the workspace root, answered in the root's own flavour.

import path from "node:path";

type PathApi = typeof path.posix;

// Pick the path flavour from the root's own shape rather than the host OS, so a
// Windows root is compared case-insensitively wherever this runs (and tests
// behave the same on every platform).
export function pathFor(root: string): PathApi {
  return /^[A-Za-z]:[\\/]/.test(root) || root.startsWith("\\\\") ? path.win32 : path.posix;
}

export function toSlash(p: string): string {
  return p.replaceAll("\\", "/");
}

/** `rel` (from path.relative) names something strictly inside the base. */
export function isInsideRel(p: PathApi, rel: string): boolean {
  if (rel === "" || rel === ".." || p.isAbsolute(rel)) return false;
  return !rel.startsWith("../") && !rel.startsWith("..\\");
}

/** Repo-relative `/` path of `abs` when it lies lexically inside `root`. */
export function lexicalRel(root: string, abs: string): string | undefined {
  const p = pathFor(root);
  const rel = p.relative(root, abs);
  return isInsideRel(p, rel) ? toSlash(rel) : undefined;
}
