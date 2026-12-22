/**
 * The three hovers over code: feature flags, the review card and blame.
 */

import { registerBranchHover } from "../branch/real-branch.js";
import { safeExternalUrl } from "../branch/safety.js";
import { toRelativeRef, whyParams } from "../briefs/params.js";
import { createPeekHover } from "../briefs/peek-hover.js";
import { registerWhyPeekHover } from "../briefs/real-hover.js";
import { createFlagHover } from "../flags/flag-hover.js";
import { registerFlagsHover } from "../flags/real-flags-hover.js";
import { ownerSummary } from "../services/owners.js";
import { repoUrn, servicesForRepo } from "../services/repo-urn.js";

import type { Core } from "./core.js";
import type { ActivateDeps } from "./deps.js";
import type { ForgeLookup } from "./forge-lookup.js";
import type { ServiceCaches } from "./service-caches.js";
import type { YourBranch } from "./your-branch.js";

export function registerHovers(deps: {
  core: Core;
  egressRoots: () => readonly string[];
  branch: YourBranch;
  forge: ForgeLookup;
  caches: ServiceCaches;
  overrides: Pick<ActivateDeps, "registerBranchHover">;
}): void {
  const { core, egressRoots, overrides } = deps;
  const { ctx, settings, log, nimbus } = core;
  const { walk, repositories } = deps.branch;
  const { forgeInRepos } = deps.forge;
  const { catalog: catalogCache, flags: flagsCache } = deps.caches;

  // The flag hover: local-index reads only (flags.list, flags.show), no model,
  // so outside the egress gate. A hover may wait, so a cold catalog is awaited.
  const flagHover = createFlagHover({
    enabled: () => settings.showFlagHover(),
    servicesFor: async (absPath) => {
      const forge = forgeInRepos(repositories(), absPath);
      if (forge === undefined) return [];
      const cached = catalogCache.peek();
      let services = cached?.services;
      if (services === undefined) {
        const r = await catalogCache.get();
        if (r.kind !== "ok") return [];
        services = r.read.services;
      }
      return servicesForRepo(services, repoUrn(forge))
        .filter((s) => s.declared)
        .map((s) => s.id);
    },
    flags: flagsCache,
    show: async (key) => {
      const client = nimbus();
      if (client === undefined) throw new Error("Nimbus: not connected to the Gateway.");
      return await client.flagsShow(key);
    },
    safeUrl: safeExternalUrl,
    settle: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    log,
  });

  // whyPeek is NOT routed through the egress gate, and that exemption is on
  // evidence: it takes no timeoutMs, returns synchronously, and carries no
  // `brief` string or AgentBriefBase — it never reaches a model. See
  // test/unit/egress-choke-point.test.ts, which asserts it is the ONLY one.
  const peekHover = createPeekHover({
    // Applied by the controller before anything is sent OR rendered, so the
    // hover's "Why? →" link carries the same safe ref the RPC does.
    relativise: (ref) => toRelativeRef(ref, egressRoots()),
    peek: async (p) => {
      const client = nimbus();
      if (client === undefined) throw new Error("Nimbus: not connected to the Gateway.");
      // `p.ref` is already relative; whyParams applies the remaining conversion,
      // since the Gateway counts lines from 1 while VS Code counts from 0.
      return await client.agentsWhyPeek(whyParams(p));
    },
    enabled: () => settings.showHoverBlame(),
    // Synchronous on purpose: the git API reference and the catalog cache are
    // both already in memory, so the hover never waits on the Gateway for this
    // line. A cold cache is filled in the background for the next hover.
    serviceLine: (absPath) => {
      const forge = forgeInRepos(repositories(), absPath);
      if (forge === undefined) return undefined;
      const read = catalogCache.peek();
      if (read === undefined) {
        void catalogCache.get();
        return undefined;
      }
      const summary = ownerSummary(servicesForRepo(read.services, repoUrn(forge)));
      return summary === undefined ? undefined : `Service: ${summary}`;
    },
    // The review card owns the walkthrough's active line; blame yields
    // exactly where the card answers, and nowhere else.
    suppressed: (t) => walk.card(t.ref, t.line) !== undefined,
    settle: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    log,
  });
  // The review card, registered before the blame hover. Each holds the line
  // alone: blame is suppressed exactly where the card answers.
  ctx.subscriptions.push(
    registerFlagsHover({ hover: flagHover }),
    (overrides.registerBranchHover ?? registerBranchHover)((absPath, line0) =>
      walk.card(absPath, line0),
    ),
    registerWhyPeekHover({ hover: peekHover, log }),
  );
}
