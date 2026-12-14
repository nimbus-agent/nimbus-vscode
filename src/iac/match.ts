import type { IacDriftFinding } from "@nimbus-dev/client";

// Matching a file's directory to an approved Terraform workdir. Pure: the
// platform is passed in, so the Windows rules are testable anywhere.

/** `\` to `/`, no trailing `/`, lower-cased on Windows; undefined unless absolute. */
export function normalizeDir(p: string, platform: string): string | undefined {
  let s = p.replaceAll("\\", "/");
  while (s.length > 1 && s.endsWith("/")) s = s.slice(0, -1);
  if (platform === "win32") s = s.toLowerCase();
  if (!(s.startsWith("/") || /^[a-zA-Z]:(\/|$)/.test(s))) return undefined;
  return s;
}

/** The finding for `dir` exactly, else for its longest proper ancestor workdir. */
export function matchWorkdir(
  dir: string,
  findings: readonly IacDriftFinding[],
  platform: string,
): { finding: IacDriftFinding; exact: boolean } | undefined {
  const d = normalizeDir(dir, platform);
  if (d === undefined) return undefined;
  let best: { finding: IacDriftFinding; len: number } | undefined;
  for (const finding of findings) {
    const wd = normalizeDir(finding.workdir, platform);
    if (wd === undefined) continue;
    if (d === wd) return { finding, exact: true };
    const prefix = wd.endsWith("/") ? wd : `${wd}/`;
    if (d.startsWith(prefix) && (best === undefined || wd.length > best.len)) {
      best = { finding, len: wd.length };
    }
  }
  return best === undefined ? undefined : { finding: best.finding, exact: false };
}
