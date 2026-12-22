/**
 * The on-call status-bar chip: a local-index read on connect, every 5 minutes, on
 * focus and on connector changes. No model is reached.
 */

import { createOncallChipController } from "../oncall/chip.js";

import type { Core } from "./core.js";
import type { ServiceCaches } from "./service-caches.js";

export function createOncallChip(core: Core, caches: ServiceCaches) {
  const { ctx, window, settings, connection } = core;
  const { oncall: oncallCache } = caches;

  const oncallChip = createOncallChipController({
    item: window.createStatusBarItem(2, 97),
    cache: oncallCache,
    enabled: () => settings.oncallShowStatusBarItem(),
    isConnected: () => connection.current().kind === "connected",
    now: () => Date.now(),
    every: (ms, fn) => {
      const handle = setInterval(fn, ms);
      return { dispose: () => clearInterval(handle) };
    },
  });
  ctx.subscriptions.push({ dispose: () => oncallChip.dispose() });

  return oncallChip;
}
