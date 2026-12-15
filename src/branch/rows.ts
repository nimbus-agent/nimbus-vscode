import type { ReviewEntry, ServiceView } from "@nimbus-dev/client";
import { personLabel, reviewerLabel } from "../people/known-people.js";
import { isSendablePersonId } from "../people/person-id.js";
import { type DeployCheck, deployVerdictLine } from "../services/deploy-check.js";
import { formatRelativeTime } from "../sidebar/relative-time.js";
import type { SidebarItem } from "../sidebar/tree-view.js";
import { canSuggestFix } from "./card.js";
import { type CiConclusion, runTitle } from "./ci.js";
import { type HandledMarks, handledState } from "./handled.js";
import { safeExternalUrl, safeRepoPath } from "./safety.js";
import type { BranchIdle, BranchState } from "./state.js";
import { isBotThread, type ReviewThread } from "./threads.js";
import { leftCount, visibleThreads } from "./walkthrough.js";

/** What the Comments group needs beyond the snapshot: the local marks and the walkthrough's position. */
export interface CommentView {
  readonly marks: HandledMarks;
  readonly showHandled: boolean;
  readonly activeKey: string | undefined;
}

export const NO_COMMENT_VIEW: CommentView = {
  marks: new Map(),
  showHandled: false,
  activeKey: undefined,
};

const RUN_ICON: Readonly<Record<CiConclusion, string>> = {
  running: "loading~spin",
  success: "pass",
  failure: "error",
  cancelled: "circle-slash",
  unknown: "question",
};

const REVIEW_VERB: Readonly<Record<string, string>> = {
  approved: "✓ approved",
  changes_requested: "✎ changes requested",
  commented: "💬 commented",
  dismissed: "dismissed",
};

const REFUSED_PATH_TIP = "Path is outside this repository — not opened";

/** The first line with text, past any HTML comments (bots open with markers). */
function firstLine(body: string, max: number): string {
  const line =
    body
      .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l !== "") ?? "";
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

function openUrl(url: string): NonNullable<SidebarItem["command"]> {
  return { command: "nimbus.branch.openUrl", title: "Open", arguments: [url] };
}

/** The one-line reason a branch has nothing to show; `disconnected` has no label here. */
export function idleText(reason: Exclude<BranchIdle, { kind: "disconnected" }>): string {
  switch (reason.kind) {
    case "no-repo":
      return "Open a folder with a git repository";
    case "detached":
      return "Detached HEAD — check out a branch";
    case "no-remote":
      return "This repository has no remote";
    case "unknown-host":
      return `${reason.host} isn't a forge Nimbus indexes`;
    case "gateway-too-old":
      return "This Gateway is too old for Your branch — update Nimbus";
    case "reviews-forbidden":
      return "The Gateway refused review reads — reconnect to declare the editor";
  }
}

function idleRows(reason: BranchIdle): SidebarItem[] {
  switch (reason.kind) {
    case "disconnected":
      return [];
    case "no-repo":
    case "detached":
    case "no-remote":
      return [{ label: idleText(reason), iconId: "info" }];
    case "unknown-host":
      return [
        {
          label: idleText(reason),
          iconId: "info",
          command: {
            command: "workbench.action.openSettings",
            title: "Open Settings",
            arguments: ["nimbus.branch.forgeHosts"],
          },
        },
      ];
    case "gateway-too-old":
    case "reviews-forbidden":
      return [{ label: idleText(reason), iconId: "warning" }];
  }
}

function latestPerReviewer(reviews: readonly ReviewEntry[]): ReviewEntry[] {
  const latest = new Map<string, ReviewEntry>();
  for (const r of reviews) {
    const key = r.authorId ?? r.authorName ?? "";
    const prev = latest.get(key);
    if (prev === undefined || r.modifiedAt >= prev.modifiedAt) latest.set(key, r);
  }
  return [...latest.values()];
}

/** The context value of a reviewer row that carries a person, for its row menu. */
export const REVIEWER_CONTEXT = "nimbus.branch.reviewer";

/**
 * A reviewer row's id: keyed on the review, never on position, and carrying
 * the view's connection generation, so a row from before a reconnect misses
 * the map of any later load, even one holding the same review.
 */
export function reviewerRowId(generation: number, reviewId: string): string {
  return `${REVIEWER_CONTEXT}:${generation}:${reviewId}`;
}

/** The person behind a reviewer row, as the view records it for its last load. */
export type ReviewerPerson = { rowId: string; personId: string; label: string };

/** The row's person, or undefined when it has no sendable id or its row id is taken. */
function reviewerPerson(
  r: ReviewEntry,
  label: string,
  generation: number,
  used: Set<string>,
): ReviewerPerson | undefined {
  const personId = r.authorId;
  if (typeof personId !== "string" || !isSendablePersonId(personId)) return undefined;
  if (typeof r.id !== "string" || r.id.trim() === "") return undefined;
  const rowId = reviewerRowId(generation, r.id);
  if (used.has(rowId)) return undefined;
  used.add(rowId);
  return { rowId, personId, label };
}

/** The rows and their people in one pass, so a row and its map entry cannot disagree. */
function reviewRows(
  reviews: readonly ReviewEntry[],
  generation: number,
): { rows: SidebarItem[]; reviewers: ReviewerPerson[] } {
  const rows: SidebarItem[] = [];
  const reviewers: ReviewerPerson[] = [];
  const used = new Set<string>();
  for (const r of latestPerReviewer(reviews)) {
    const verb = r.state === null ? undefined : REVIEW_VERB[r.state];
    if (verb === undefined) continue;
    // One name for the row and its person: never an address.
    const name = personLabel(r.authorName, "a reviewer");
    const item: SidebarItem = {
      label: `${name} ${verb}`,
      iconId: "account",
    };
    const url = safeExternalUrl(r.url);
    const row = url === undefined ? item : { ...item, command: openUrl(url) };
    const person = reviewerPerson(r, name, generation, used);
    if (person === undefined) {
      rows.push(row);
      continue;
    }
    reviewers.push(person);
    rows.push({ ...row, id: person.rowId, contextValue: REVIEWER_CONTEXT });
  }
  return { rows, reviewers };
}

function threadDescriptionParts(replies: number, state: ReturnType<typeof handledState>): string[] {
  const parts: string[] = [];
  if (replies > 0) parts.push(replies === 1 ? "1 reply" : `${replies} replies`);
  if (state === "handled") parts.push("handled");
  if (state === "reopened") parts.push("new reply since you handled it");
  return parts;
}

function threadRow(
  repoRoot: string,
  t: ReviewThread,
  view: CommentView,
  withPath = false,
): SidebarItem {
  const author = reviewerLabel(t.root.authorName);
  const first = t.root.body === null ? "" : firstLine(t.root.body, 60);
  const text = first === "" ? "(no text)" : first;
  const quoted = `${author}: "${text}"`;
  const where = [
    ...(withPath && t.path !== null ? [t.path] : []),
    ...(t.line === null ? [] : [`L${t.line}`]),
  ];
  const label = where.length === 0 ? quoted : `${where.join(" ")} ${quoted}`;
  const state = handledState(t, view.marks);
  const parts = threadDescriptionParts(t.replies.length, state);
  const refused = t.path !== null && safeRepoPath(repoRoot, t.path) === undefined;
  return {
    id: `nimbus.branch.thread:${t.key}`,
    label,
    iconId: view.activeKey === t.key ? "arrow-right" : "comment",
    ...(parts.length === 0 ? {} : { description: parts.join(" · ") }),
    ...(refused ? { tooltip: REFUSED_PATH_TIP } : {}),
    // The step decides how to show the thread (file, URL or refusal).
    command: { command: "nimbus.branch.goToComment", title: "Go to Comment", arguments: [t.key] },
    // ".fixable" marks a thread Suggest a fix can act on, for the row menu.
    contextValue: `nimbus.branch.thread${state === "handled" ? ".handled" : ""}${canSuggestFix(repoRoot, t) ? ".fixable" : ""}`,
    payload: { key: t.key },
  };
}

function commentRows(
  repoRoot: string,
  threads: readonly ReviewThread[],
  truncated: boolean,
  view: CommentView,
) {
  const byPath = new Map<string, SidebarItem[]>();
  const conversation: SidebarItem[] = [];
  const bots: SidebarItem[] = [];
  for (const t of visibleThreads(threads, view.marks, view.showHandled)) {
    // A bot's thread leaves the file groups, so its row names the file itself.
    if (isBotThread(t)) {
      bots.push(threadRow(repoRoot, t, view, true));
      continue;
    }
    const row = threadRow(repoRoot, t, view);
    if (t.path === null) {
      conversation.push(row);
      continue;
    }
    const list = byPath.get(t.path);
    if (list === undefined) byPath.set(t.path, [row]);
    else list.push(row);
  }
  const groups: SidebarItem[] = [];
  for (const [path, children] of byPath) {
    groups.push({ id: `nimbus.branch.file:${path}`, label: path, iconId: "file", children });
  }
  if (conversation.length > 0) {
    groups.push({
      id: "nimbus.branch.conversation",
      label: "Conversation",
      iconId: "comment-discussion",
      children: conversation,
    });
  }
  if (bots.length > 0) {
    groups.push({ id: "nimbus.branch.bots", label: "Bots", iconId: "hubot", children: bots });
  }
  if (truncated) groups.push({ label: "Showing the newest 500 comments", iconId: "info" });
  const { left, total } = leftCount(threads, view.marks);
  return {
    // The count in the label changes with every handled mark; the id keeps the
    // group the same row to VS Code, so it stays expanded.
    id: "nimbus.branch.comments",
    label: `Comments (${left} of ${total} left)`,
    iconId: "comment-discussion",
    contextValue: "nimbus.branch.comments",
    children: groups,
  } satisfies SidebarItem;
}

/**
 * Whether to say "draft": GitHub keeps `draft: true` on a closed draft, and
 * calling a closed or merged PR a draft would mislead. An absent state is not
 * closed.
 */
export function showsDraft(prDraft: boolean | undefined, state: string | undefined): boolean {
  return prDraft === true && state !== "closed" && state !== "merged";
}

function prRows(s: Extract<BranchState, { kind: "ready" }>, age: string): SidebarItem[] {
  const pr = s.pr;
  if (pr === undefined) {
    // In the forge's own words.
    const what = s.forge.service === "gitlab" ? "merge request" : "pull request";
    return [
      {
        label: `No ${what} indexed for ${s.branch}`,
        iconId: "git-pull-request",
        tooltip: `Nimbus indexes only the 20 most recent ${what}s per repository, refreshed at the connector's sync interval. A new or older branch may not be indexed yet.`,
      },
      {
        label: "Sync now",
        iconId: "sync",
        command: { command: "nimbus.branch.syncNow", title: "Sync Now" },
      },
    ];
  }
  const label = pr.number === undefined ? pr.title : `#${pr.number} ${pr.title}`;
  const parts = [
    ...(showsDraft(s.prDraft, pr.state) ? ["draft"] : []),
    ...(pr.state === undefined ? [] : [pr.state]),
    `checked ${age}`,
  ];
  const description = parts.join(" · ");
  const url = safeExternalUrl(pr.url);
  return [
    {
      label,
      description,
      iconId: "git-pull-request",
      contextValue: "nimbus.branch.pr",
      ...(url === undefined ? {} : { command: openUrl(url) }),
    },
  ];
}

function runRow(
  run: NonNullable<Extract<BranchState, { kind: "ready" }>["run"]>,
  now: number,
): SidebarItem {
  const { candidate, conclusion } = run;
  const url = safeExternalUrl(candidate.url);
  return {
    label: `CI: ${runTitle(candidate.title)}`,
    description: `${conclusion} · updated ${formatRelativeTime(now, candidate.modified_at)}`,
    iconId: RUN_ICON[conclusion],
    ...(url === undefined ? {} : { command: openUrl(url) }),
  };
}

export const DEPLOY_GROUP_ID = "nimbus.branch.deployCheck";
export const OPEN_DEPLOY_CHECK = "nimbus.branch.openDeployCheck";

/** The group's placeholder: its children load on expand, never with the root. */
export interface DeployGroupPayload {
  readonly branch: string;
  readonly services: readonly ServiceView[];
}

function deployGroupRow(branch: string, services: readonly ServiceView[]): SidebarItem {
  return {
    id: DEPLOY_GROUP_ID,
    label: "Deploy check",
    iconId: "rocket",
    children: [],
    collapsible: true,
    expanded: true,
    // What the group was rendered from, so expanding it never re-reads the catalog.
    payload: { branch, services } satisfies DeployGroupPayload,
  };
}

/** The command's arguments, or undefined unless it is exactly two strings. */
export function deployCheckArgs(raw: unknown): [string, string] | undefined {
  if (!Array.isArray(raw) || raw.length !== 2) return undefined;
  const [service, branch] = raw as unknown[];
  return typeof service === "string" && typeof branch === "string" ? [service, branch] : undefined;
}

/** One service's row under the group. */
export function deployCheckRow(serviceId: string, branch: string, check: DeployCheck): SidebarItem {
  const line = deployVerdictLine(check);
  return {
    id: `${DEPLOY_GROUP_ID}:${serviceId}`,
    label: serviceId,
    iconId: "rocket",
    ...(line === undefined ? {} : { description: line.replace(/^Deploy check: /, "") }),
    command: {
      command: OPEN_DEPLOY_CHECK,
      title: "Open Deploy Check",
      arguments: [serviceId, branch],
    },
  };
}

export const DEPLOY_FAILED_ROW: SidebarItem = {
  label: "Couldn't run the deploy check",
  iconId: "warning",
};

/** Render a branch snapshot as sidebar rows. Pure: every string shown is built here. */
export function branchRows(
  s: BranchState,
  now: number,
  view: CommentView = NO_COMMENT_VIEW,
  deployServices: readonly ServiceView[] = [],
): SidebarItem[] {
  return branchRowsAndReviewers(s, now, view, deployServices).rows;
}

type ReadyState = Extract<BranchState, { kind: "ready" }>;

function reviewSection(
  s: ReadyState,
  view: CommentView,
  generation: number,
): { rows: SidebarItem[]; reviewers: ReviewerPerson[] } {
  const rows: SidebarItem[] = [];
  if (s.reviews === undefined) return { rows, reviewers: [] };
  const { rows: children, reviewers } = reviewRows(s.reviews.reviews, generation);
  if (children.length > 0) {
    rows.push({
      id: "nimbus.branch.reviews",
      label: "Reviews",
      iconId: "eye",
      ...(s.reviews.reviewsTruncated ? { description: "(newest 100)" } : {}),
      children,
    });
  }
  if (s.reviews.threads.length > 0) {
    rows.push(commentRows(s.repoRoot, s.reviews.threads, s.reviews.truncated, view));
  }
  return { rows, reviewers };
}

/**
 * The rows, plus the person behind each reviewer row that carries one.
 * `generation` is the view's connection generation (see `reviewerRowId`).
 */
export function branchRowsAndReviewers(
  s: BranchState,
  now: number,
  view: CommentView = NO_COMMENT_VIEW,
  deployServices: readonly ServiceView[] = [],
  generation = 0,
): { rows: SidebarItem[]; reviewers: ReviewerPerson[] } {
  if (s.kind === "idle") return { rows: idleRows(s.reason), reviewers: [] };

  const rows: SidebarItem[] = [];
  const age = formatRelativeTime(now, s.checkedAt);
  if (s.error !== undefined) {
    rows.push({ label: `Couldn't refresh: ${s.error}`, iconId: "warning" });
  }

  rows.push(...prRows(s, age));
  if (s.run !== undefined) rows.push(runRow(s.run, now));
  if (deployServices.length > 0) rows.push(deployGroupRow(s.branch, deployServices));
  const section = reviewSection(s, view, generation);
  rows.push(...section.rows);
  return { rows, reviewers: section.reviewers };
}
