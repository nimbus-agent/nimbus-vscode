import type { ReviewEntry } from "@nimbus-dev/client";
import { formatRelativeTime } from "../sidebar/relative-time.js";
import type { SidebarItem } from "../sidebar/tree-view.js";
import type { CiConclusion } from "./ci.js";
import { safeExternalUrl, safeRepoPath } from "./safety.js";
import type { BranchIdle, BranchState } from "./state.js";
import type { ReviewThread } from "./threads.js";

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

function firstLine(body: string, max: number): string {
  const line = body.split(/\r?\n/)[0] ?? "";
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

function openUrl(url: string): NonNullable<SidebarItem["command"]> {
  return { command: "nimbus.branch.openUrl", title: "Open", arguments: [url] };
}

function idleRows(reason: BranchIdle): SidebarItem[] {
  switch (reason.kind) {
    case "disconnected":
      return [];
    case "no-repo":
      return [{ label: "Open a folder with a git repository", iconId: "info" }];
    case "detached":
      return [{ label: "Detached HEAD — check out a branch", iconId: "info" }];
    case "no-remote":
      return [{ label: "This repository has no remote", iconId: "info" }];
    case "unknown-host":
      return [
        {
          label: `${reason.host} isn't a forge Nimbus indexes`,
          iconId: "info",
          command: {
            command: "workbench.action.openSettings",
            title: "Open Settings",
            arguments: ["nimbus.branch.forgeHosts"],
          },
        },
      ];
    case "gateway-too-old":
      return [
        { label: "This Gateway is too old for Your branch — update Nimbus", iconId: "warning" },
      ];
    case "reviews-forbidden":
      return [
        {
          label: "The Gateway refused review reads — reconnect to declare the editor",
          iconId: "warning",
        },
      ];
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

function reviewRows(reviews: readonly ReviewEntry[]): SidebarItem[] {
  const rows: SidebarItem[] = [];
  for (const r of latestPerReviewer(reviews)) {
    const verb = r.state === null ? undefined : REVIEW_VERB[r.state];
    if (verb === undefined) continue;
    const item: SidebarItem = {
      label: `${r.authorName ?? "unknown reviewer"} ${verb}`,
      iconId: "account",
    };
    const url = safeExternalUrl(r.url);
    rows.push(url === undefined ? item : { ...item, command: openUrl(url) });
  }
  return rows;
}

function threadRow(repoRoot: string, t: ReviewThread): SidebarItem {
  const author = t.root.authorName ?? "unknown reviewer";
  const text = t.root.body === null ? "(no text)" : firstLine(t.root.body, 60);
  const quoted = `${author}: "${text}"`;
  const label = t.line === null ? quoted : `L${t.line} ${quoted}`;
  const n = t.replies.length;
  const description = n === 0 ? undefined : n === 1 ? "1 reply" : `${n} replies`;
  const base: SidebarItem = {
    label,
    iconId: "comment",
    ...(description === undefined ? {} : { description }),
  };
  if (t.path === null) {
    const url = safeExternalUrl(t.root.url);
    return url === undefined ? base : { ...base, command: openUrl(url) };
  }
  const abs = safeRepoPath(repoRoot, t.path);
  if (abs === undefined) return { ...base, tooltip: REFUSED_PATH_TIP };
  return {
    ...base,
    command: {
      command: "nimbus.branch.openComment",
      title: "Open Comment",
      arguments: [abs, t.line],
    },
  };
}

function commentRows(repoRoot: string, threads: readonly ReviewThread[], truncated: boolean) {
  const byPath = new Map<string, SidebarItem[]>();
  const conversation: SidebarItem[] = [];
  for (const t of threads) {
    const row = threadRow(repoRoot, t);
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
    groups.push({ label: path, iconId: "file", children });
  }
  if (conversation.length > 0) {
    groups.push({ label: "Conversation", iconId: "comment-discussion", children: conversation });
  }
  if (truncated) groups.push({ label: "Showing the newest 500 comments", iconId: "info" });
  return {
    label: `Comments (${threads.length})`,
    iconId: "comment-discussion",
    children: groups,
  } satisfies SidebarItem;
}

/** Render a branch snapshot as sidebar rows. Pure: every string shown is built here. */
export function branchRows(s: BranchState, now: number): SidebarItem[] {
  if (s.kind === "idle") return idleRows(s.reason);

  const rows: SidebarItem[] = [];
  const age = formatRelativeTime(now, s.checkedAt);
  if (s.error !== undefined) {
    rows.push({ label: `Couldn't refresh: ${s.error}`, iconId: "warning" });
  }

  if (s.pr === undefined) {
    rows.push({
      label: `No pull request indexed for ${s.branch}`,
      iconId: "git-pull-request",
      tooltip:
        "Nimbus indexes only the 20 most recent pull requests per repository, refreshed at the connector's sync interval. A new or older branch may not be indexed yet.",
    });
    rows.push({
      label: "Sync now",
      iconId: "sync",
      command: { command: "nimbus.branch.syncNow", title: "Sync Now" },
    });
  } else {
    const pr = s.pr;
    const label = pr.number === undefined ? pr.title : `#${pr.number} ${pr.title}`;
    const description = pr.state === undefined ? `checked ${age}` : `${pr.state} · checked ${age}`;
    const url = safeExternalUrl(pr.url);
    rows.push({
      label,
      description,
      iconId: "git-pull-request",
      ...(url === undefined ? {} : { command: openUrl(url) }),
    });
  }

  if (s.run !== undefined) {
    const { candidate, conclusion } = s.run;
    const url = safeExternalUrl(candidate.url);
    rows.push({
      label: `CI: ${candidate.title}`,
      description: `${conclusion} · updated ${formatRelativeTime(now, candidate.modified_at)}`,
      iconId: RUN_ICON[conclusion],
      ...(url === undefined ? {} : { command: openUrl(url) }),
    });
  }

  if (s.reviews !== undefined) {
    const children = reviewRows(s.reviews.reviews);
    if (children.length > 0) {
      rows.push({
        label: "Reviews",
        iconId: "eye",
        ...(s.reviews.reviewsTruncated ? { description: "(newest 100)" } : {}),
        children,
      });
    }
    if (s.reviews.threads.length > 0) {
      rows.push(commentRows(s.repoRoot, s.reviews.threads, s.reviews.truncated));
    }
  }
  return rows;
}
