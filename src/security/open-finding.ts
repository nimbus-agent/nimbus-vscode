// Resolves a located finding to a file the editor may open. Pure: no `vscode`.

import { safeRepoPath } from "../branch/safety.js";
import { lineFromIndex } from "../context/row-actions.js";
import { resolveContained } from "../scm/contain-path.js";
import type { FindingLocation } from "./findings.js";

/**
 * `rawMeta` is index data, so the path is checked lexically, then by realpath
 * against each workspace folder. A secret-named file is accepted: this surface
 * exists to take the user to it. `line` is zero-based.
 */
export async function resolveFindingFile(
  loc: Extract<FindingLocation, { kind: "code" }>,
  folders: readonly string[],
  realpath: (p: string) => Promise<string | undefined>,
): Promise<{ target: string; line: number } | undefined> {
  const abs = safeRepoPath(loc.repoRoot, loc.file);
  if (abs === undefined) return undefined;
  for (const folder of folders) {
    const r = await resolveContained(realpath, folder, abs);
    if ((r.where === "ok" || r.where === "secret") && r.target !== undefined) {
      return { target: r.target, line: lineFromIndex(loc.startLine) };
    }
  }
  return undefined;
}
