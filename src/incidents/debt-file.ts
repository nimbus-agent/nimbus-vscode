import { basename } from "node:path";

import type { IncidentDebtSymbol } from "@nimbus-dev/client";
import { safeRepoPath } from "../branch/safety.js";
import { redactAddresses } from "../email-shaped.js";
import { noCodicons, plainLine } from "../markdown-text.js";
import { resolveContained } from "../scm/contain-path.js";

// Pure: which files of an incident-debt result this window may open. The root
// is a path on the Gateway's machine, so nothing is opened unless it resolves to
// a regular file inside a workspace folder here. No `vscode`.

export interface DebtFileDeps {
  /** The window's folders on this machine. */
  folders(): readonly string[];
  realpath(p: string): Promise<string | undefined>;
  isFile(p: string): Promise<boolean>;
}

/**
 * An absolute path on this machine. Node calls `/app` absolute on Windows too,
 * where it would mean the current drive: another machine's root, not this one's.
 */
export function isLocalRoot(root: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32" ? /^(?:[A-Za-z]:[\\/]|\\\\)/.test(root) : root.startsWith("/");
}

/**
 * The resolved file and the folder it is in, or undefined when it may not be
 * opened. One folder calling it secret refuses it, whatever another says: with
 * nested folders the inner one no longer sees the name that gave it away.
 */
export async function resolveDebtFile(
  s: Pick<IncidentDebtSymbol, "root" | "file">,
  deps: DebtFileDeps,
): Promise<{ target: string; folder: string } | undefined> {
  if (!isLocalRoot(s.root)) return undefined;
  const abs = safeRepoPath(s.root, s.file);
  if (abs === undefined) return undefined;
  let found: { target: string; folder: string } | undefined;
  for (const folder of deps.folders()) {
    const r = await resolveContained(deps.realpath, folder, abs);
    if (r.where === "secret") return undefined;
    if (r.where === "ok" && r.target !== undefined) found ??= { target: r.target, folder };
  }
  return found !== undefined && (await deps.isFile(found.target)) ? found : undefined;
}

export interface DebtPick {
  label: string;
  description: string;
  symbol: IncidentDebtSymbol;
}

/** One pick row per symbol that can be opened now, in the result's order. */
export async function debtPicks(
  symbols: readonly IncidentDebtSymbol[],
  deps: DebtFileDeps,
): Promise<DebtPick[]> {
  const text = (s: string, max: number): string => noCodicons(plainLine(redactAddresses(s), max));
  const manyFolders = deps.folders().length > 1;
  const found = await Promise.all(symbols.map((s) => resolveDebtFile(s, deps)));
  return symbols.flatMap((symbol, i) => {
    const file = found[i];
    if (file === undefined) return [];
    const where = manyFolders ? ` · ${text(basename(file.folder), 60)}` : "";
    return [
      {
        label: text(symbol.name, 200) || "(unnamed)",
        description: `${text(symbol.file, 300)}${where}`,
        symbol,
      },
    ];
  });
}
