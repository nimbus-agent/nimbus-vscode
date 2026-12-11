import { join } from "node:path";
import { isWithinRoot } from "../chat/attachment-paths.js";

/**
 * Review comments and their URLs come from third parties. These two guards
 * decide what the extension will ever open: only http(s) links, and only
 * paths that stay inside the repository.
 */

export function safeExternalUrl(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    // The parsed href, not the raw text: what is opened is exactly what was checked.
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

const BS = String.fromCodePoint(92);

/** Absolute path inside `repoRoot`, or `undefined` if `path` is missing or escapes it. */
export function safeRepoPath(repoRoot: string, path: string | null): string | undefined {
  if (!path) return undefined;
  // Refuse absolute paths of either platform, whatever the host is.
  if (path.startsWith("/") || path.startsWith(BS) || /^[A-Za-z]:/.test(path)) return undefined;
  if (
    path
      .split("/")
      .flatMap((s) => s.split(BS))
      .includes("..")
  )
    return undefined;
  const absolute = join(repoRoot, path);
  return isWithinRoot(repoRoot, absolute) ? absolute : undefined;
}
