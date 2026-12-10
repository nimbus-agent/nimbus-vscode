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

export function prCompareUrl(input: {
  base: PrSide;
  head: PrSide;
  title: string;
}): { url: string; fork: boolean } | undefined {
  const { base, head } = input;
  const service = base.forge.service;
  const host = base.forge.host;
  if (head.forge.service !== service || head.forge.host !== host || !HOST.test(host)) {
    return undefined;
  }
  const baseRepo = encodedPath(base.forge.repo);
  const headRepo = encodedPath(head.forge.repo);
  const baseBranch = encodedPath(base.branch);
  const headBranch = encodedPath(head.branch);
  if (
    baseRepo === undefined ||
    headRepo === undefined ||
    baseBranch === undefined ||
    headBranch === undefined
  ) {
    return undefined;
  }
  // parseRemote keeps the repository's case; the forge does not care.
  const fork = base.forge.repo.toLowerCase() !== head.forge.repo.toLowerCase();
  const title = input.title.slice(0, PR_URL_TITLE_MAX);
  const origin = `https://${host}`;
  let url: string | undefined;
  if (service === "github") {
    if (ownerName(base.forge.repo) === undefined) return undefined;
    const headOwner = ownerName(head.forge.repo);
    if (headOwner === undefined) return undefined;
    const headRef = fork
      ? `${headOwner.map(encodeURIComponent).join(":")}:${headBranch}`
      : headBranch;
    const q = new URLSearchParams({ expand: "1", title });
    url = `${origin}/${baseRepo}/compare/${baseBranch}...${headRef}?${q}`;
  } else if (service === "gitlab") {
    // A cross-project target needs a numeric project id the extension does not
    // have; opened on the fork, GitLab pre-selects the fork's parent.
    const q = new URLSearchParams({
      "merge_request[source_branch]": head.branch,
      "merge_request[target_branch]": base.branch,
      "merge_request[title]": title,
    });
    url = `${origin}/${fork ? headRepo : baseRepo}/-/merge_requests/new?${q}`;
  } else {
    if (ownerName(base.forge.repo) === undefined || ownerName(head.forge.repo) === undefined) {
      return undefined;
    }
    // Bitbucket Cloud's cross-repository `dest` form could not be confirmed
    // (2026-12-09), so a fork gets no link — Copy only — rather than a guess.
    if (fork) return undefined;
    const q = new URLSearchParams({ source: head.branch, dest: base.branch });
    url = `${origin}/${baseRepo}/pull-requests/new?${q}`;
  }
  const checked = finish(url, host);
  return checked === undefined ? undefined : { url: checked, fork };
}
