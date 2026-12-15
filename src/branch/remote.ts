import type { RemoteLike } from "../scm/git-types.js";

export type ForgeService = "github" | "gitlab" | "bitbucket";

export interface ForgeRepo {
  readonly service: ForgeService;
  readonly repo: string;
  readonly host: string;
}

const BUILT_IN_HOSTS: Readonly<Record<string, ForgeService>> = {
  "github.com": "github",
  "gitlab.com": "gitlab",
  "bitbucket.org": "bitbucket",
};

function isService(v: unknown): v is ForgeService {
  return v === "github" || v === "gitlab" || v === "bitbucket";
}

/** Splits a remote URL into host and path; undefined for anything that is not a network URL. */
function splitUrl(url: string): { host: string; path: string } | undefined {
  const trimmed = url.trim();
  // scp-like: [user@]host:path (no scheme, and the colon is not followed by a port-only segment)
  const scp = /^(?:[^@/:\s]+@)?([^@/:\s]+):(?!\/\/)(.+)$/.exec(trimmed);
  if (scp && !trimmed.includes("://")) {
    return { host: scp[1] ?? "", path: scp[2] ?? "" };
  }
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(trimmed);
  if (m) return { host: m[1] ?? "", path: m[2] ?? "" };
  return undefined;
}

// Linear scans, not `/\/+$/`: a regex anchored at the end retries from every
// slash of a long run, which is quadratic on a hostile URL.
function trimSlashes(path: string, leading: boolean): string {
  let start = 0;
  let end = path.length;
  while (end > start && path.codePointAt(end - 1) === 47) end -= 1;
  if (leading) while (start < end && path.codePointAt(start) === 47) start += 1;
  return path.slice(start, end);
}

function trimRepoPath(path: string): string {
  const noSlash = trimSlashes(path, false);
  const noGit = noSlash.toLowerCase().endsWith(".git") ? noSlash.slice(0, -4) : noSlash;
  return trimSlashes(noGit, true);
}

export function parseRemote(
  url: string,
  forgeHosts: Readonly<Record<string, unknown>>,
): ForgeRepo | undefined {
  const parts = splitUrl(url);
  if (!parts) return undefined;
  const host = parts.host.toLowerCase();
  if (host === "") return undefined;
  let service: ForgeService | undefined = BUILT_IN_HOSTS[host];
  for (const [key, value] of Object.entries(forgeHosts)) {
    if (key.toLowerCase() === host && isService(value)) service = value;
  }
  if (service === undefined) return undefined;
  const repo = trimRepoPath(parts.path);
  if (repo === "") return undefined;
  return { service, repo, host };
}

export function chooseRemote(
  remotes: readonly RemoteLike[],
  upstreamRemote: string | undefined,
): RemoteLike | undefined {
  const usable = remotes.filter((r) => r.fetchUrl !== undefined && r.fetchUrl !== "");
  if (upstreamRemote !== undefined) {
    const up = usable.find((r) => r.name === upstreamRemote);
    if (up) return up;
  }
  return usable.find((r) => r.name === "origin") ?? usable[0];
}

/**
 * The forge of a repository: its chosen remote, parsed. Takes the repository
 * itself, not a path, so a caller holding a repository root (the context
 * panel's Service section) needs no path-containment lookup — a root is not
 * inside itself, and looking it up as a file found nothing.
 */
export function forgeOfRepository(
  repo: { remotes(): readonly RemoteLike[]; upstreamRemote(): string | undefined } | undefined,
  forgeHosts: Readonly<Record<string, unknown>>,
): ForgeRepo | undefined {
  if (repo === undefined) return undefined;
  const remote = chooseRemote(repo.remotes(), repo.upstreamRemote());
  if (remote?.fetchUrl === undefined) return undefined;
  return parseRemote(remote.fetchUrl, forgeHosts);
}
