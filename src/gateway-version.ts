import type { Logger } from "./logging.js";

// A per-connection read of the Gateway's version, for features that are safe
// only on a Gateway that has a given change. Pure: no `vscode`.

/** Share create and record-tab proposals need Nimbus#2483, first released in 12.13.0. */
export const EDITOR_APPROVALS_VERSION = "12.13.0";

/** A secret scan that runs in the background and takes a folder needs Nimbus#2495. */
export const FOLDER_SCAN_VERSION = "12.14.0";

/** Pre-reviewing a branch that has no pull request needs Nimbus#2494. */
export const DRAFT_PREREVIEW_VERSION = "12.14.0";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/**
 * Whether `version` is at least `floor`. Only a plain `x.y.z` counts: a
 * prerelease (`12.13.0-dev`) or anything else unparsable counts as older,
 * since a pre-release build may predate the change.
 */
export function versionAtLeast(version: string, floor: string): boolean {
  const v = SEMVER.exec(version);
  const f = SEMVER.exec(floor);
  if (v === null || f === null) return false;
  for (let i = 1; i <= 3; i++) {
    const a = Number(v[i]);
    const b = Number(f[i]);
    if (a !== b) return a > b;
  }
  return true;
}

export interface VersionReader {
  diagGetVersion(): Promise<{ version: string }>;
}

/**
 * The gate. A read is cached per client object, so a slow reply from an old
 * connection never fills a new one's entry. A failed or timed-out read is not
 * cached, and that call answers "older".
 */
export function createVersionGate(opts: { timeoutMs: number; log: Logger }): {
  atLeast(client: VersionReader, floor: string): Promise<boolean>;
} {
  const cache = new WeakMap<object, Promise<string>>();

  function read(client: VersionReader): Promise<string> {
    const hit = cache.get(client);
    if (hit !== undefined) return hit;
    const call = client.diagGetVersion().then((v) => v.version);
    call.catch(() => {}); // a late rejection after the timeout is not unhandled
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = Promise.race([
      call,
      new Promise<string>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error("timeout"));
        }, opts.timeoutMs);
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
    cache.set(client, attempt);
    attempt.catch(() => {
      // Only this attempt's own entry; a newer retry may already be cached.
      if (cache.get(client) === attempt) cache.delete(client);
    });
    return attempt;
  }

  return {
    async atLeast(client, floor) {
      try {
        return versionAtLeast(await read(client), floor);
      } catch {
        opts.log.debug("gateway version: not read; treating as older");
        return false;
      }
    },
  };
}
