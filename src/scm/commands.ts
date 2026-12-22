import { containCommand } from "../command-failure.js";
import { oneShotInvokeOptions, replyOrNotify } from "../quick-ask.js";
import { generateCommitMessage } from "./commands/commit.js";
import type { ScmCommandDeps, ScmSend } from "./commands/deps.js";
import { generateDocstrings, generateTests } from "./commands/editor.js";
import { reviewChanges } from "./commands/review.js";

export {
  type CollectedDiff,
  collectDiff,
  collectedToFiles,
  collectedToOmissions,
  type DiffSource,
  editorContextMeta,
  type NothingReviewableReason,
  scopeSource,
  selectNothingReviewableReason,
  warnCollectedOmissions,
} from "./commands/collected.js";
export type { ScmClientLike, ScmCommandDeps } from "./commands/deps.js";

/**
 * The one place these commands send from: this file is the only one under scm/
 * that may name the raw call, so the others are handed this.
 */
function scmSend(deps: ScmCommandDeps): ScmSend {
  return async (client, prompt, title, meta) => {
    const options = oneShotInvokeOptions(deps.agent());
    deps.log.debug(`scm: sending ${prompt.length} chars to agentInvoke`);
    // The seam owns the progress indicator so it can hold it back until the
    // pre-flight gate has cleared the send.
    const result = await client.agentInvoke(prompt, options, meta, title);
    return replyOrNotify(result, deps.window);
  };
}

export function createScmCommands(deps: ScmCommandDeps): {
  generateCommitMessage(): Promise<void>;
  /**
   * `preferFile`: an absolute path; when a repository contains it, that one is
   * reviewed with no multi-repo Quick Pick (the context panel's row, which
   * counted that repository's changes).
   */
  reviewChanges(preferFile?: string): Promise<void>;
  generateTests(): Promise<void>;
  generateDocstrings(): Promise<void>;
} {
  const invoke = scmSend(deps);

  const contain = <A extends unknown[]>(
    internalName: string,
    humanName: string,
    body: (...a: A) => Promise<void>,
  ) => containCommand({ internalName, humanName, window: deps.window, log: deps.log }, body);

  return {
    generateCommitMessage: contain("generateCommitMessage", "commit message", () =>
      generateCommitMessage(deps, invoke),
    ),
    reviewChanges: contain("reviewChanges", "review", (preferFile?: string) =>
      reviewChanges(deps, invoke, preferFile),
    ),
    generateTests: contain("generateTests", "generate tests", () => generateTests(deps, invoke)),
    generateDocstrings: contain("generateDocstrings", "generate docstrings", () =>
      generateDocstrings(deps, invoke),
    ),
  };
}
