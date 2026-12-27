// One brief's way out and back: the send with its failure story, then the tab.

import { RETRY } from "../../command-read.js";
import { type GatedBriefs, isEgressCancelled } from "../../egress/gated-client.js";
import { errMsg, type Logger } from "../../logging.js";
import { stripControls } from "../../markdown-text.js";
import type { MessageOptionsLike } from "../../vscode-shim.js";
import { type BriefId, briefSpec } from "../catalog.js";

export interface BriefSendDeps {
  /** undefined = disconnected. */
  briefs(): GatedBriefs | undefined;
  openReadonly(title: string, content: string): Promise<void>;
  window: {
    showErrorMessage(
      msg: string,
      opts?: MessageOptionsLike,
      ...items: string[]
    ): Thenable<string | undefined>;
  };
  log: Logger;
}

export function connected(deps: BriefSendDeps): GatedBriefs | undefined {
  const briefs = deps.briefs();
  if (briefs === undefined) {
    void deps.window.showErrorMessage("Nimbus: not connected to the Gateway.");
  }
  return briefs;
}

// One place for the whole SEND failure story: cancelled is silent,
// everything else shows the message verbatim with a Retry that re-runs the
// SAME resolved args. Retry goes back through the gate — it is a new send
// and gets no bypass for having been attempted once. Wraps only the send —
// callers do whatever comes after (rendering, remembering a namespace)
// outside this, via `afterSend`, so a post-send failure can never be
// mistaken for a send failure or trigger a re-send.
export async function contain<T>(
  deps: BriefSendDeps,
  id: BriefId,
  body: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await body();
  } catch (e) {
    if (isEgressCancelled(e)) {
      deps.log.debug(`nimbus.brief.${id} cancelled at the pre-flight preview`);
      return undefined;
    }
    deps.log.error(`nimbus.brief.${id} failed: ${errMsg(e)}`);
    const answer = await deps.window.showErrorMessage(
      `Nimbus ${briefSpec(id).label} failed: ${errMsg(e)}`,
      {},
      RETRY,
    );
    return answer === RETRY ? contain(deps, id, body) : undefined;
  }
}

// Runs after a successful send. The brief already reached the Gateway, so a
// failure here — opening the read-only tab, a render throw, a workspaceState
// write — is not a send failure: it must not produce the "failed" message
// (the user would retry a brief that already succeeded, causing a needless
// second send) and it is not a success worth announcing either. Logged only.
export async function afterSend(
  deps: BriefSendDeps,
  id: BriefId,
  fn: () => Promise<void>,
): Promise<void> {
  try {
    await fn();
  } catch (e) {
    deps.log.error(`nimbus.brief.${id} succeeded but the follow-up failed: ${errMsg(e)}`);
  }
}

export async function show(deps: BriefSendDeps, id: BriefId, content: string): Promise<void> {
  await deps.openReadonly(`Nimbus — ${briefSpec(id).label}.md`, stripControls(content));
}

/** A send and, when it answered, its tab. */
export async function sendAndShow<B>(
  deps: BriefSendDeps,
  id: BriefId,
  send: () => Promise<B | undefined>,
  render: (brief: B) => string,
): Promise<void> {
  const brief = await contain(deps, id, send);
  if (brief === undefined) return;
  await afterSend(deps, id, () => show(deps, id, render(brief)));
}
