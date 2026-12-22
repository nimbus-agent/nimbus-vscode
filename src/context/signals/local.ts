// The signals read from data already in hand: problems, git and connectors.

import type { CiConclusion } from "../../branch/ci.js";
import { isValidRef, ROW_COMMAND_IDS } from "../protocol.js";
import type { ContextSnapshot } from "../snapshot.js";
import {
  type BranchRowInput,
  SECTION_TITLES,
  type SignalDeps,
  type SignalRow,
  type SignalSection,
} from "./shapes.js";

const CI_LABEL: Readonly<Record<CiConclusion, string | undefined>> = {
  success: "CI ✓",
  failure: "CI ✗",
  running: "CI running",
  cancelled: "CI cancelled",
  // Nothing worth saying: the row would only repeat that it does not know.
  unknown: undefined,
};

function prLabel(pr: NonNullable<BranchRowInput["pr"]>): string {
  if (pr.number !== undefined) return `PR #${pr.number}`;
  if (pr.state !== undefined) return `PR ${pr.state}`;
  return "PR";
}

function commentsLabel(b: BranchRowInput): string | undefined {
  if (b.total === undefined || b.total <= 0 || b.left === undefined) return undefined;
  if (b.left === 0) return "no comments left";
  return `${b.left} ${b.left === 1 ? "comment" : "comments"} left`;
}

/** `PR #142 · draft · 5 comments left · CI ✗`, leaving out each part with nothing to say. */
export function branchRowLabel(b: BranchRowInput): string | undefined {
  const ci = b.ci === undefined ? undefined : CI_LABEL[b.ci];
  const draft = b.pr?.draft === true ? "draft" : undefined;
  const parts = [
    b.pr === undefined ? undefined : prLabel(b.pr),
    draft,
    commentsLabel(b),
    ci,
  ].filter((part): part is string => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

// Errors and warnings only. Information and Hint are excluded for the same
// reason the lightbulb never offers them: they are not problems the user asked
// for help with.
const WARNING = 1;

export function problemsSection(snapshot: ContextSnapshot, _deps: SignalDeps): SignalSection {
  const base = { id: "problems" as const, title: SECTION_TITLES.problems };
  const path = snapshot.path;
  if (path === undefined) return { ...base, rows: [], empty: "No file open." };
  const rows = snapshot.diagnostics
    .filter((d) => d.severity <= WARNING)
    .slice()
    .sort((a, b) => a.line - b.line)
    // Lines are zero-based inside the extension and one-based everywhere a
    // human reads them, gutters included.
    .map(
      (d): SignalRow => ({
        label: `Line ${d.line + 1}: ${d.message}`,
        iconId: d.severity === 0 ? "error" : "warning",
        // Opens the lightbulb on that diagnostic, where the Nimbus actions are.
        // Only for a path goToProblem will accept (parseProblemTarget refuses
        // a ref over 255 chars or with control characters): otherwise the row
        // stays plain text rather than a button that does nothing.
        ...(isValidRef(path)
          ? {
              action: {
                kind: "command",
                id: ROW_COMMAND_IDS.goToProblem,
                args: [{ ref: path, line: d.line, character: d.character }],
              },
            }
          : {}),
      }),
    );
  if (rows.length === 0) return { ...base, rows, empty: "No errors or warnings in this file." };
  return { ...base, rows };
}

export function gitSection(snapshot: ContextSnapshot, deps: SignalDeps): SignalSection {
  const base = { id: "git" as const, title: SECTION_TITLES.git };
  const git = snapshot.git;
  if (git === undefined) return { ...base, rows: [], empty: "No git repository here." };
  // A detached HEAD opens Your branch too: the view says why it has nothing.
  const rows: SignalRow[] = [
    {
      label: git.branch ?? "Detached HEAD",
      iconId: "git-branch",
      action: { kind: "command", id: ROW_COMMAND_IDS.branchView },
    },
  ];
  // Only when the collector actually looked AND has something to report. An
  // unread changedPaths renders no row: "0 uncommitted files" beside a
  // correct branch name is a statement the panel has not earned. A read that
  // found nothing renders no row either — the branch row already shows the
  // section looked, and a zero is noise on the majority of ticks.
  const changed = git.changedPaths;
  if (changed !== undefined && changed.length > 0) {
    rows.push({
      label: `${changed.length} uncommitted ${changed.length === 1 ? "file" : "files"}`,
      iconId: "diff",
      // Reviews the repository these were counted in — see
      // nimbus.context.reviewChanges in activation/editor-commands.ts.
      action: { kind: "command", id: ROW_COMMAND_IDS.reviewChanges },
    });
  }
  // Only when the watcher describes the same repository AND branch this
  // section does. The watcher's tick is async: right after a checkout or a
  // move to another repository it still holds the old answer, which must not
  // be shown beside the new branch name.
  const b = deps.branch?.();
  const label = b === undefined ? undefined : branchRowLabel(b);
  if (
    b !== undefined &&
    label !== undefined &&
    b.repoRoot === git.repoRoot &&
    b.branch === git.branch
  ) {
    rows.push({
      label,
      iconId: "git-pull-request",
      action: { kind: "command", id: ROW_COMMAND_IDS.branchView },
    });
  }
  return { ...base, rows };
}

// Degraded connectors, read from the summary the status-bar poll already
// computed — see SignalDeps.connectorHealth. Makes no Gateway call of its
// own, which is why it is registered as a local signal below.
export function connectorsSection(_snapshot: ContextSnapshot, deps: SignalDeps): SignalSection {
  const { names } = deps.connectorHealth();
  return {
    id: "connectors",
    title: SECTION_TITLES.connectors,
    suppressWhenEmpty: true,
    rows: names.map((name) => ({
      label: name,
      detail: "sync failing",
      iconId: "warning",
      action: { kind: "connector", serviceId: name },
    })),
  };
}
