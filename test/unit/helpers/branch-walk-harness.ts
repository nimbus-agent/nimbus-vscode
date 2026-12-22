// The walkthrough controller over a fake editor, and the threads it walks.

import type { RefCandidate, ReviewEntry } from "@nimbus-dev/client";
import type { HandledMark, HandledMarks } from "../../../src/branch/handled.js";
import type { BranchState } from "../../../src/branch/state.js";
import type { ReviewThread } from "../../../src/branch/threads.js";
import {
  createWalkController,
  type StepPresenter,
  type WalkControllerDeps,
} from "../../../src/branch/walk-controller.js";

export const WIN = process.platform === "win32";
const ROOT = WIN ? "C:\\repo" : "/repo";
export const abs = (p: string): string =>
  WIN ? `${ROOT}\\${p.replaceAll("/", "\\")}` : `${ROOT}/${p}`;
export const NOW = 1_700_000_000_000;

export function thread(key: string, path: string | null, line: number | null): ReviewThread {
  const root = {
    id: key,
    authorName: "bob",
    body: `body of ${key}`,
    modifiedAt: NOW - 1000,
    url: null,
    path,
    line,
    inReplyTo: null,
  } as ReviewEntry;
  return { key, root, replies: [], path, line, lastActivityAt: NOW - 1000 };
}

const PR = { id: "pr1", url: "https://github.com/o/r/pull/1" } as RefCandidate;

export function ready(
  threads: ReviewThread[],
  over: Partial<{ branch: string; pr: RefCandidate | undefined }> = {},
): BranchState {
  return {
    kind: "ready",
    repoRoot: ROOT,
    branch: over.branch ?? "feat",
    forge: { service: "github", repo: "o/r", host: "github.com" },
    pr: "pr" in over ? over.pr : PR,
    prDraft: undefined,
    run: undefined,
    reviews: { reviews: [], reviewsTruncated: false, threads, truncated: false },
    error: undefined,
    checkedAt: NOW,
  };
}

// The same ready state with the reviews read dropped, as before they load.
export const noReviews = (s: BranchState): BranchState =>
  s.kind === "ready" ? { ...s, reviews: undefined } : s;

export const T1 = thread("t1", "src/a.ts", 42);
export const T2 = thread("t2", "src/b.ts", 7);

type RevealResult = Awaited<ReturnType<StepPresenter["reveal"]>>;

export function harness(initial: BranchState, opts: { pick?: (string | undefined)[] } = {}) {
  const calls: string[] = [];
  const infos: string[] = [];
  const picks: (readonly string[])[] = [];
  const actions: [string, string][] = [];
  const docs: { title: string; content: string }[] = [];
  const hoverSaw: (string | undefined)[] = [];
  let state = initial;
  let marks: Map<string, HandledMark> = new Map();
  let reveal: (absPath: string, line: number) => Promise<RevealResult> = async (_p, line) => ({
    line0: line - 1,
    clamped: false,
    dirty: false,
  });
  const changed = new Set<string>();
  const binary = new Set<string>();
  const pickQueue = [...(opts.pick ?? [])];
  // Holds showDocument / looksBinary open so a test can move the walk on while
  // a fallback is still waiting.
  let holdDoc: Promise<void> | undefined;
  let holdBinary: Promise<void> | undefined;
  const presenter: StepPresenter = {
    reveal: (p, l) => {
      calls.push(`reveal ${p} ${l}`);
      return reveal(p, l);
    },
    showHover: async () => {
      calls.push("showHover");
      hoverSaw.push(c.active()?.key);
    },
    showDocument: async (title, content) => {
      calls.push("showDocument");
      docs.push({ title, content });
      await holdDoc;
    },
    clear: () => {
      calls.push("clear");
    },
  };
  const deps: WalkControllerDeps = {
    state: () => state,
    marks: (_k): HandledMarks => marks,
    showHandled: () => false,
    fileChanged: (_r, p) => changed.has(p),
    looksBinary: async (p) => {
      await holdBinary;
      return binary.has(p);
    },
    presenter,
    pickAction: async (items) => {
      picks.push(items);
      return pickQueue.shift();
    },
    onAction: async (action, key) => {
      actions.push([action, key]);
    },
    onActiveChange: () => {
      calls.push("onActiveChange");
    },
    info: (m) => {
      infos.push(m);
    },
    now: () => NOW,
  };
  const c = createWalkController(deps);
  return {
    c,
    calls,
    infos,
    picks,
    actions,
    docs,
    hoverSaw,
    changed,
    binary,
    setState: (s: BranchState) => {
      state = s;
    },
    setMarks: (m: Map<string, HandledMark>) => {
      marks = m;
    },
    holdDocument: (p: Promise<void>) => {
      holdDoc = p;
    },
    holdBinaryCheck: (p: Promise<void>) => {
      holdBinary = p;
    },
    setReveal: (f: typeof reveal) => {
      reveal = f;
    },
  };
}
