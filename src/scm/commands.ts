import { reportCommandFailure } from "../command-failure.js";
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

  // Runs a handler body under one shared try/catch so a throw anywhere inside
  // it — including repo/client resolution, which call injected deps whose
  // types don't forbid throwing — is reported the same way collectDiff and
  // send failures already are, instead of escaping as an unhandled rejection.
  const contain =
    <A extends unknown[]>(
      internalName: string,
      humanName: string,
      body: (...a: A) => Promise<void>,
    ) =>
    async (...a: A): Promise<void> => {
      try {
        await body(...a);
      } catch (e) {
        reportCommandFailure(e, {
          internalName,
          humanName,
          window: deps.window,
          log: deps.log,
        });
      }
    };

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
