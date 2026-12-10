import { isAbsolute, relative, sep } from "node:path";

import { isSecretPath } from "./diff.js";

/**
 * Where a path really points. A path as written can sit inside the repository
 * while a symlink leads out of it, or to a secret file under an innocent name.
 */
export type Containment = "ok" | "outside" | "secret" | "unresolved";

export async function containPath(
  realpath: (p: string) => Promise<string | undefined>,
  root: string,
  absPath: string,
): Promise<Containment> {
  return (await resolveContained(realpath, root, absPath)).where;
}

/**
 * As containPath, plus the resolved target that was checked, so a caller can
 * read exactly that path rather than resolving the link a second time.
 */
export async function resolveContained(
  realpath: (p: string) => Promise<string | undefined>,
  root: string,
  absPath: string,
): Promise<{ where: Containment; target?: string }> {
  const [realRoot, target] = await Promise.all([realpath(root), realpath(absPath)]);
  if (realRoot === undefined || target === undefined) return { where: "unresolved" };
  const rel = relative(realRoot, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { where: "outside" };
  }
  return { where: isSecretPath(rel.split(sep).join("/")) ? "secret" : "ok", target };
}
