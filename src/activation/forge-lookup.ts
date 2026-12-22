/**
 * Which forge repository a file or a repository root belongs to, read from its
 * repository's remote.
 */

import { type ForgeRepo, forgeOfRepository } from "../branch/remote.js";
import type { GitRepositoryLike } from "../scm/git-types.js";
import { createRealGitApi } from "../scm/real-git.js";
import { findRepoByRoot, repoContaining } from "../scm/repo-select.js";

import type { Core } from "./core.js";
import type { ActivateDeps } from "./deps.js";

export function createForgeLookup(core: Core, git: ActivateDeps["git"]) {
  const { settings, log } = core;

  const gitApi = git ?? createRealGitApi(log);
  // The forge repository a path (a file, or a repository root) belongs to, read
  // from its repository's remote. Shared by Open Referenced Item and the
  // context panel's Service signal.
  const forgeInRepos = (
    repos: readonly GitRepositoryLike[],
    fileName: string,
  ): ForgeRepo | undefined =>
    forgeOfRepository(repoContaining(repos, fileName), settings.branchForgeHosts());
  // A repository ROOT is not inside itself, so it is matched exactly, never by
  // the file-containment lookup above.
  const forgeForRoot = async (repoRoot: string): Promise<ForgeRepo | undefined> => {
    const api = await gitApi();
    return forgeOfRepository(
      findRepoByRoot(api?.repositories() ?? [], repoRoot),
      settings.branchForgeHosts(),
    );
  };
  const forgeForPath = async (fileName: string): Promise<ForgeRepo | undefined> => {
    const api = await gitApi();
    return forgeInRepos(api?.repositories() ?? [], fileName);
  };

  return { gitApi, forgeInRepos, forgeForRoot, forgeForPath };
}

export type ForgeLookup = ReturnType<typeof createForgeLookup>;
