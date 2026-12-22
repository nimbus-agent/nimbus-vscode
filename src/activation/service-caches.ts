/**
 * The cached local-index reads behind the panel, hovers, chip and commands. All
 * belong to the Gateway that answered them, so one `drop` clears them together.
 */

import { createDeclaredServices } from "../branch/deploy-check-commands.js";
import { createCostCache } from "../cost/cache.js";
import { createFlagsCache } from "../flags/flags-cache.js";
import { createIacDriftCache } from "../iac/drift-cache.js";
import { createOncallNowCache } from "../oncall/now-cache.js";
import { createOncallServiceCache } from "../oncall/service-cache.js";
import { createKnownPeople } from "../people/known-people.js";
import { createPersonCache } from "../people/person-cache.js";
import { createUnsupportedLatch } from "../rpc-errors.js";
import { createCatalogCache } from "../services/catalog-cache.js";
import { createDeployCheckCache } from "../services/deploy-check.js";

import type { Core } from "./core.js";

export function createServiceCaches(core: Core) {
  const { log, nimbus, connectedClient } = core;

  // Methods this Gateway turned out not to serve (pre-review today); a new
  // connection may be a different Gateway, so it is cleared beside the caches.
  const unsupportedLatch = createUnsupportedLatch();

  // The on-call chip: oncall.now reads the local index and reaches no model, so
  // it sits outside the egress gate. Built above resubscribe(), which tells it of
  // connector-config changes. It reads on connect, every 5 minutes, on focus and
  // on those changes; its reads are never logged, since they name people.
  const oncallCache = createOncallNowCache({
    client: connectedClient,
    now: () => Date.now(),
    log,
    latch: unsupportedLatch,
  });
  // Who is on call for one service: the context panel's lines and the narrowed
  // tab. It shares the chip cache's latch, so the two are always cleared together.
  const oncallServiceCache = createOncallServiceCache({
    client: connectedClient,
    now: () => Date.now(),
    log,
    latch: unsupportedLatch,
  });
  // A service's cost: the context panel's lines and *Show Cost of a Service…*.
  // Its own latch key; cleared with the other service caches and on disconnect.
  const costCache = createCostCache({
    client: connectedClient,
    now: () => Date.now(),
    log,
    latch: unsupportedLatch,
  });

  // The service catalog and deploy checks: read-only Gateway calls that reach
  // no model, so outside the egress gate. Built once; the context panel, hover,
  // branch view and reconnect handling share these.
  const catalogCache = createCatalogCache({ client: connectedClient, now: () => Date.now(), log });
  const deployCheckCache = createDeployCheckCache({
    client: connectedClient,
    now: () => Date.now(),
    log,
  });
  const flagsCache = createFlagsCache({
    client: connectedClient,
    now: () => Date.now(),
    log,
  });
  // Your branch's Deploy check group, from the catalog; its last-known lists
  // are dropped with the caches so a new Gateway never shows the old one's.
  const declaredServices = createDeclaredServices({ catalog: catalogCache });
  // The latest Terraform drift check, read through the raw client (it reaches
  // no model). Its latch key is cleared with the others on reconnect.
  const iacDriftCache = createIacDriftCache({
    client: () => nimbus(),
    now: () => Date.now(),
    log,
    latch: unsupportedLatch,
  });
  // The people met in this window (reviewers, owners, you) and the person
  // cards read for them: both belong to the Gateway that named them, so a
  // reconnect clears them with the caches above. The reviewer rows rely on
  // this, since Your branch does not hand the registry an empty list on
  // reconnect; it only stops resolving its old rows.
  const knownPeople = createKnownPeople();
  const personCache = createPersonCache({
    client: connectedClient,
    now: () => Date.now(),
  });

  const drop = (): void => {
    knownPeople.clear();
    personCache.clear();
    iacDriftCache.clear();
    oncallCache.clear();
    oncallServiceCache.clear();
    costCache.clear();
    catalogCache.clear();
    deployCheckCache.clear();
    flagsCache.clear();
    declaredServices.clear();
    unsupportedLatch.clear();
  };

  return {
    latch: unsupportedLatch,
    oncall: oncallCache,
    oncallService: oncallServiceCache,
    cost: costCache,
    catalog: catalogCache,
    deployCheck: deployCheckCache,
    flags: flagsCache,
    declaredServices,
    iacDrift: iacDriftCache,
    knownPeople,
    personCache,
    drop,
  };
}

export type ServiceCaches = ReturnType<typeof createServiceCaches>;
