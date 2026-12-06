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
  const repo = parts.path
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "")
    .replace(/^\/+/, "");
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
