// What the watcher would read now: which repository, branch and forge, or why none.

import type { GitRepositoryLike } from "../../scm/git-types.js";
import { findRepoByRoot, repoContaining } from "../../scm/repo-select.js";
import { chooseRemote, type ForgeRepo, parseRemote } from "../remote.js";
import type { BranchIdle } from "../state.js";

export type Target<Client> =
  | { kind: "idle"; reason: BranchIdle }
  | {
      kind: "ready";
      client: Client;
      repo: GitRepositoryLike;
      branch: string;
      forge: ForgeRepo;
    };

export interface TargetDeps<Client> {
  client(): Client | undefined;
  repositories(): readonly GitRepositoryLike[];
  activeFileName(): string | undefined;
  forgeHosts(): Readonly<Record<string, unknown>>;
}

export function targetKey(repoRoot: string, branch: string): string {
  return `${repoRoot}\u0000${branch}`;
}

/** Best effort: the text between `@` / `//` and the next `:` or `/`. */
function hostOf(url: string): string {
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]*@)?([^/:]+)/i.exec(url.trim());
  return (m?.[1] ?? url).toLowerCase();
}

export function createTargetResolver<Client>(deps: TargetDeps<Client>): () => Target<Client> {
  // The last repository resolved, kept when focus moves to an untitled,
  // virtual or diff editor (repoContaining cannot choose among several then).
  let lastRepoRoot: string | undefined;

  function pickRepo(): GitRepositoryLike | undefined {
    const repos = deps.repositories();
    const file = deps.activeFileName();
    const containing = file === undefined ? undefined : repoContaining(repos, file);
    if (containing !== undefined) {
      // Remembered whether or not the target turns out ready (a detached
      // HEAD in repo B must still keep B when focus moves to an untitled tab).
      lastRepoRoot = containing.rootPath;
      return containing;
    }
    // The first repository is the fallback only when nothing was resolved yet
    // (or the last one has since closed).
    const last = lastRepoRoot === undefined ? undefined : findRepoByRoot(repos, lastRepoRoot);
    return last ?? repos[0];
  }

  return () => {
    const client = deps.client();
    if (client === undefined) return { kind: "idle", reason: { kind: "disconnected" } };
    const repo = pickRepo();
    if (repo === undefined) return { kind: "idle", reason: { kind: "no-repo" } };
    const branch = repo.branch();
    if (branch === undefined) return { kind: "idle", reason: { kind: "detached" } };
    const remote = chooseRemote(repo.remotes(), repo.upstreamRemote());
    if (remote?.fetchUrl === undefined) return { kind: "idle", reason: { kind: "no-remote" } };
    const forge = parseRemote(remote.fetchUrl, deps.forgeHosts());
    if (forge === undefined) {
      return { kind: "idle", reason: { kind: "unknown-host", host: hostOf(remote.fetchUrl) } };
    }
    return { kind: "ready", client, repo, branch, forge };
  };
}
