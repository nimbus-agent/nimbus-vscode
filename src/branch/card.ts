import { stripControls } from "../markdown-text.js";
import { reviewerLabel } from "../people/known-people.js";
import { isSecretPath } from "../scm/diff.js";
import { formatRelativeTime } from "../sidebar/relative-time.js";
import type { HandledState } from "./handled.js";
import { safeRepoPath } from "./safety.js";
import type { ReviewThread } from "./threads.js";

// Where a review thread anchors in the editor, and what its hover card says.
// Reviewer text is untrusted: it only ever lands in `text` (for appendText).
// `actions` is built from constants plus the encoded thread key, nothing else.

export type StepAnchor =
  | { kind: "line"; absPath: string; line: number }
  | { kind: "file"; absPath: string }
  | { kind: "none"; reason: "conversation" | "refused-path" };

export function stepAnchor(repoRoot: string, t: ReviewThread): StepAnchor {
  if (t.path === null) return { kind: "none", reason: "conversation" };
  const absPath = safeRepoPath(repoRoot, t.path);
  if (absPath === undefined) return { kind: "none", reason: "refused-path" };
  if (t.line === null) return { kind: "file", absPath };
  return { kind: "line", absPath, line: t.line };
}

/**
 * A fix needs a line of code inside the repository to diff against, in a file
 * that may be read for a payload (never an isSecretPath one).
 */
export function canSuggestFix(repoRoot: string, t: ReviewThread): boolean {
  return stepAnchor(repoRoot, t).kind === "line" && t.path !== null && !isSecretPath(t.path);
}

export function forgeLabel(service: string): string {
  switch (service) {
    case "github":
      return "GitHub";
    case "gitlab":
      return "GitLab";
    case "bitbucket":
      return "Bitbucket";
    default:
      return "the forge";
  }
}

export interface CardInput {
  thread: ReviewThread;
  position: number;
  count: number;
  state: HandledState;
  now: number;
  service: string;
  drift: boolean;
  hasUrl: boolean;
  /** The step is on a line of code in the checkout, so a fix can be diffed. */
  canFix: boolean;
}

export const HOVER_COMMANDS: readonly string[] = [
  "nimbus.branch.suggestFix",
  "nimbus.branch.draftReply",
  "nimbus.branch.markHandled",
  "nimbus.branch.markUnhandled",
  "nimbus.branch.openOnForge",
  "nimbus.branch.previousComment",
  "nimbus.branch.nextComment",
];

/** Command-link argument for a thread key; parentheses are escaped so it cannot close the link. */
export function commandArg(key: string): string {
  return encodeURIComponent(JSON.stringify([key]))
    .replaceAll("(", "%28")
    .replaceAll(")", "%29");
}

const NO_TEXT = "(no text)";

export function renderCard(c: CardInput): { text: string[]; actions: string } {
  const { thread: t } = c;
  const header = [
    reviewerLabel(t.root.authorName, true),
    formatRelativeTime(c.now, t.root.modifiedAt),
    ...(t.path === null ? [] : [t.line === null ? t.path : `${t.path} L${t.line}`]),
    `comment ${c.position} of ${c.count}`,
  ].join(" · ");

  const text = [header, t.root.body ?? NO_TEXT];
  for (const r of t.replies) text.push(`↳ ${reviewerLabel(r.authorName)}: ${r.body ?? NO_TEXT}`);
  if (c.state === "reopened") text.push("New reply since you handled it.");
  if (c.state === "handled") text.push("Handled (only on this machine).");
  if (c.drift) text.push("Line is from the PR's version; it may have moved.");

  const arg = commandArg(t.key);
  const link = (label: string, id: string, withArg: boolean): string => {
    const query = withArg ? `?${arg}` : "";
    return `[${label}](command:${id}${query})`;
  };
  const actions = [
    ...(c.canFix ? [link("Suggest a fix", "nimbus.branch.suggestFix", true)] : []),
    link("Draft reply", "nimbus.branch.draftReply", true),
    c.state === "handled"
      ? link("Mark unhandled", "nimbus.branch.markUnhandled", true)
      : link("Mark handled", "nimbus.branch.markHandled", true),
    ...(c.hasUrl
      ? [link(`Open on ${forgeLabel(c.service)}`, "nimbus.branch.openOnForge", true)]
      : []),
    link("← Previous", "nimbus.branch.previousComment", false),
    link("Next →", "nimbus.branch.nextComment", false),
  ].join(" · ");

  return { text: text.map(stripControls), actions };
}

/** Plain-text document for the full conversation; opened as source, never rendered. */
export function conversationDocument(c: CardInput): string {
  return [`# Review thread on ${forgeLabel(c.service)}`, ...renderCard(c).text].join("\n\n");
}
