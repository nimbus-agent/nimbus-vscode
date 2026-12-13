import type { ForgeRepo } from "../branch/remote.js";
import { safeExternalUrl } from "../branch/safety.js";

// The forge page that opens a new pull request for a drafted description. Every
// part comes from the user's own git remotes and branch names, which a cloned
// repository can craft, so each is validated before it is put in a URL and the
// result is checked again after.

export const PR_URL_TITLE_MAX = 200;

export interface PrSide {
  readonly forge: ForgeRepo;
  readonly branch: string;
}

const HOST = /^[a-z0-9.-]+$/;

/** Each "/"-separated segment non-empty and not "." or ".."; undefined otherwise. */
function segments(path: string): string[] | undefined {
  const parts = path.split("/");
  return parts.every((p) => p !== "" && p !== "." && p !== "..") ? parts : undefined;
}

function encodedPath(path: string): string | undefined {
  return segments(path)?.map(encodeURIComponent).join("/");
}

/** GitHub and Bitbucket repositories are exactly owner/name, with no ":" (their fork delimiter). */
function ownerName(repo: string): [string, string] | undefined {
  const parts = segments(repo);
  if (parts?.length !== 2 || repo.includes(":")) return undefined;
  return [parts[0] ?? "", parts[1] ?? ""];
}

function finish(url: string, host: string): string | undefined {
  try {
    if (new URL(url).hostname !== host) return undefined;
  } catch {
    return undefined;
  }
  return safeExternalUrl(url);
}

interface Encoded {
  readonly origin: string;
  readonly baseRepo: string;
  readonly headRepo: string;
  readonly baseBranch: string;
  readonly headBranch: string;
  readonly fork: boolean;
  readonly title: string;
}

function encodeSides(base: PrSide, head: PrSide, title: string): Encoded | undefined {
  const { service, host } = base.forge;
  if (head.forge.service !== service || head.forge.host !== host || !HOST.test(host)) {
    return undefined;
  }
  const baseRepo = encodedPath(base.forge.repo);
  const headRepo = encodedPath(head.forge.repo);
  const baseBranch = encodedPath(base.branch);
  const headBranch = encodedPath(head.branch);
  if (!baseRepo || !headRepo || !baseBranch || !headBranch) return undefined;
  return {
    origin: `https://${host}`,
    baseRepo,
    headRepo,
    baseBranch,
    headBranch,
    // parseRemote keeps the repository's case; the forge does not care.
    fork: base.forge.repo.toLowerCase() !== head.forge.repo.toLowerCase(),
    title: title.slice(0, PR_URL_TITLE_MAX),
  };
}

function githubUrl(e: Encoded, base: PrSide, head: PrSide): string | undefined {
  const headOwner = ownerName(head.forge.repo);
  if (ownerName(base.forge.repo) === undefined || headOwner === undefined) return undefined;
  const headRef = e.fork
    ? `${headOwner.map(encodeURIComponent).join(":")}:${e.headBranch}`
    : e.headBranch;
  const q = new URLSearchParams({ expand: "1", title: e.title });
  return `${e.origin}/${e.baseRepo}/compare/${e.baseBranch}...${headRef}?${q}`;
}

function gitlabUrl(e: Encoded, base: PrSide, head: PrSide): string {
  // A cross-project target needs a numeric project id the extension does not
  // have; opened on the fork, GitLab pre-selects the fork's parent.
  const q = new URLSearchParams({
    "merge_request[source_branch]": head.branch,
    "merge_request[target_branch]": base.branch,
    "merge_request[title]": e.title,
  });
  return `${e.origin}/${e.fork ? e.headRepo : e.baseRepo}/-/merge_requests/new?${q}`;
}

function bitbucketUrl(e: Encoded, base: PrSide, head: PrSide): string | undefined {
  // Bitbucket Cloud's cross-repository `dest` form could not be confirmed
  // (2026-12-09), so a fork gets no link — Copy only — rather than a guess.
  if (e.fork) return undefined;
  if (ownerName(base.forge.repo) === undefined || ownerName(head.forge.repo) === undefined) {
    return undefined;
  }
  const q = new URLSearchParams({ source: head.branch, dest: base.branch });
  return `${e.origin}/${e.baseRepo}/pull-requests/new?${q}`;
}

const BUILDERS: Record<
  ForgeRepo["service"],
  (e: Encoded, base: PrSide, head: PrSide) => string | undefined
> = { github: githubUrl, gitlab: gitlabUrl, bitbucket: bitbucketUrl };

export function prCompareUrl(input: {
  base: PrSide;
  head: PrSide;
  title: string;
}): { url: string; fork: boolean } | undefined {
  const { base, head } = input;
  const e = encodeSides(base, head, input.title);
  if (e === undefined) return undefined;
  const url = BUILDERS[base.forge.service](e, base, head);
  const checked = url === undefined ? undefined : finish(url, base.forge.host);
  return checked === undefined ? undefined : { url: checked, fork: e.fork };
}

/**
 * The forge page of one pull / merge request, for "Open in Browser". Built from
 * the same host and encoded-path rules as the compare link; undefined for
 * Bitbucket, an unknown service, or any part that does not validate.
 */
export function forgeItemUrl(
  remote: { readonly host: string; readonly service: string; readonly repo: string },
  n: number,
): string | undefined {
  if (!Number.isSafeInteger(n) || n < 1 || !HOST.test(remote.host)) return undefined;
  const path = encodedPath(remote.repo);
  if (path === undefined) return undefined;
  let url: string;
  if (remote.service === "github") {
    if (ownerName(remote.repo) === undefined) return undefined;
    url = `https://${remote.host}/${path}/pull/${n}`;
  } else if (remote.service === "gitlab") {
    url = `https://${remote.host}/${path}/-/merge_requests/${n}`;
  } else {
    return undefined;
  }
  return finish(url, remote.host);
}
