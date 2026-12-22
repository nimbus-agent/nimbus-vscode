/**
 * Reads again, on the window regaining focus, what is read on a timer.
 */

import type { Core } from "./core.js";

export function watchWindowFocus(
  core: Core,
  oncallChip: { focused(): void },
  approvals: { focused(): void },
): void {
  const { ctx, window } = core;

  const windowStateSub = window.onDidChangeWindowState?.((e) => {
    if (e.focused) {
      oncallChip.focused();
      approvals.focused();
    }
  });
  if (windowStateSub !== undefined) ctx.subscriptions.push(windowStateSub);
}
