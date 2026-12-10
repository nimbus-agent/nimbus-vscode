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
  const [realRoot, target] = await Promise.all([realpath(root), realpath(absPath)]);
  if (realRoot === undefined || target === undefined) return "unresolved";
  const rel = relative(realRoot, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return "outside";
  }
  return isSecretPath(rel.split(sep).join("/")) ? "secret" : "ok";
}
