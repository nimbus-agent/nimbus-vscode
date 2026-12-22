// Review threads and the commands that draft against them.

import type { ReviewEntry } from "@nimbus-dev/client";
import { vi } from "vitest";
import {
  createReviewCommands,
  type ReviewCommandDeps,
} from "../../../src/branch/review-commands.js";
import type { BranchState } from "../../../src/branch/state.js";
import type { ReviewThread } from "../../../src/branch/threads.js";

export const ROOT = "/repo";

function entry(over: Partial<ReviewEntry>): ReviewEntry {
  return {
    id: "c1",
    authorId: null,
    authorName: "bob",
    state: null,
    kind: "inline",
    body: "please handle 503 too",
    modifiedAt: 1,
    url: "https://github.com/o/r/pull/7#discussion_r1",
    path: "src/a.ts",
    line: 30,
    inReplyTo: null,
    ...over,
  };
}

export function thread(
  over: Partial<ReviewThread> = {},
  root: Partial<ReviewEntry> = {},
): ReviewThread {
  return {
    key: "c1",
    root: entry(root),
    replies: [],
    path: "src/a.ts",
    line: 30,
    lastActivityAt: 1,
    ...over,
  };
}

export function state(threads: ReviewThread[]): BranchState {
  return {
    kind: "ready",
    repoRoot: ROOT,
    branch: "feat/x",
    forge: { service: "github", repo: "o/r", host: "github.com" },
    pr: {
      id: "github:o/r#7",
      service: "github",
      type: "pr",
      title: "Fix login retries",
      url: "https://github.com/o/r/pull/7",
      modified_at: 1,
    },
    prDraft: undefined,
    run: undefined,
    reviews: { reviews: [], reviewsTruncated: false, threads, truncated: false },
    error: undefined,
    checkedAt: 1,
  };
}

export const FILE = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n");
export const FIX_REPLY = `\`\`\`ts\n${Array.from({ length: 11 }, (_, i) => `fixed ${i + 25}`).join("\n")}\n\`\`\``;

export function harness(over: Partial<ReviewCommandDeps> = {}, threads = [thread()]) {
  const invoke = vi.fn().mockResolvedValue({ reply: FIX_REPLY });
  const deps: ReviewCommandDeps = {
    state: () => state(threads),
    invoke: () => invoke,
    agent: () => "",
    textOf: vi.fn().mockResolvedValue(FILE),
    looksBinary: vi.fn().mockResolvedValue(false),
    realpath: vi.fn(async (p: string) => p),
    fileChanged: () => false,
    fileDirty: () => false,
    openDiff: vi.fn().mockResolvedValue(undefined),
    openUntitled: vi.fn().mockResolvedValue(undefined),
    copy: vi.fn().mockResolvedValue(undefined),
    openExternal: vi.fn().mockResolvedValue(true),
    window: {
      showErrorMessage: vi.fn(),
      showInformationMessage: vi.fn().mockResolvedValue(undefined),
      showWarningMessage: vi.fn(),
    } as unknown as ReviewCommandDeps["window"],
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ...over,
  };
  return { deps, invoke, cmds: createReviewCommands(deps) };
}

export const messages = (deps: ReviewCommandDeps): string[] =>
  [
    deps.window.showInformationMessage,
    deps.window.showWarningMessage,
    deps.window.showErrorMessage,
  ].flatMap((f) => vi.mocked(f).mock.calls.map((c) => String(c[0])));
