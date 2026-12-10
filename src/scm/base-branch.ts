// Which branch a pull request would merge into: the candidates a Quick Pick
// offers, and the one it pre-selects. Pure — the git reads happen in the
// command. VS Code's git API exposes no symbolic-ref target, so `<remote>/HEAD`
// cannot be followed; the choice is by name.

export interface BaseCandidate {
  /** Absent for a local branch. Kept apart from `name`: branch names contain "/". */
  readonly remote?: string;
  readonly name: string;
  readonly label: string;
  /** Fully qualified, so a tag of the same name cannot change what git reads. */
  readonly ref: string;
}

export function baseCandidates(input: {
  remotes: readonly { remote: string; branches: readonly string[] }[];
  local: readonly string[];
  current: string;
  upstream?: { remote: string; name: string };
}): BaseCandidate[] {
  const { upstream } = input;
  const remote: BaseCandidate[] = [];
  for (const r of input.remotes) {
    for (const name of r.branches) {
      if (upstream?.remote === r.remote && upstream.name === name) {
        continue;
      }
      remote.push({
        remote: r.remote,
        name,
        label: `${r.remote}/${name}`,
        ref: `refs/remotes/${r.remote}/${name}`,
      });
    }
  }
  if (remote.length > 0) return remote;
  // Never fetched, or no remote at all: compare against a local branch.
  return input.local
    .filter((name) => name !== input.current)
    .map((name) => ({ name, label: name, ref: `refs/heads/${name}` }));
}

const UPSTREAM_REMOTE = "upstream";
const UPSTREAM_NAMES = ["main", "master"];
const OWN_NAMES = ["main", "master", "develop"];

export function preselect(
  cands: readonly BaseCandidate[],
  upstreamRemote: string | undefined,
): BaseCandidate | undefined {
  const find = (remote: string, name: string): BaseCandidate | undefined =>
    cands.find((c) => c.remote === remote && c.name === name);
  for (const name of UPSTREAM_NAMES) {
    const hit = find(UPSTREAM_REMOTE, name);
    if (hit !== undefined) return hit;
  }
  // The branch's own remote first, then origin: a branch pushed to a fork
  // remote that holds nothing else still has its base on origin.
  for (const remote of new Set([upstreamRemote ?? "origin", "origin"])) {
    for (const name of OWN_NAMES) {
      const hit = find(remote, name);
      if (hit !== undefined) return hit;
    }
  }
  return cands[0];
}
