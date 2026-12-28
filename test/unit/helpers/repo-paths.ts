// The fake repository's root on this platform, and a repo-relative path under it.

export const WIN = process.platform === "win32";
export const ROOT = WIN ? "C:\\repo" : "/repo";
export const abs = (p: string): string =>
  WIN ? `${ROOT}\\${p.replaceAll("/", "\\")}` : `${ROOT}/${p}`;
