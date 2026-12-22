import { sameFile } from "../briefs/params.js";
import {
  type CardInput,
  canSuggestFix,
  conversationDocument,
  forgeLabel,
  renderCard,
  stepAnchor,
} from "./card.js";
import { type HandledMarks, handledState, prKeyOf } from "./handled.js";
import { safeExternalUrl } from "./safety.js";
import type { ShownThread } from "./shown.js";
import type { BranchState } from "./state.js";
import type { ReviewThread } from "./threads.js";
import { step, visibleThreads, walkTarget } from "./walkthrough.js";

// Drives Next / Previous / Go-to across review threads. Pure: the editor is
// reached only through the injected presenter. The active step is committed
// (and announced) BEFORE the hover is asked for, so the hover provider always
// sees the step it is being asked about. "Handled" is local, never "resolved".

export type RevealResult = { line0: number; clamped: boolean; dirty: boolean } | { missing: true };

export interface StepPresenter {
  /** Opens the file, clamps the 1-based `line` into it, selects and decorates it. */
  reveal(absPath: string, line: number): Promise<RevealResult>;
  showHover(): Promise<void>;
  showDocument(title: string, content: string): Promise<void>;
  clear(): void;
}

export interface WalkControllerDeps {
  state(): BranchState;
  marks(prKey: string): HandledMarks;
  showHandled(): boolean;
  fileChanged(repoRoot: string, path: string): boolean;
  /** Whether a file the editor would not open holds binary data (a NUL early on). */
  looksBinary(absPath: string): Promise<boolean>;
  presenter: StepPresenter;
  pickAction(items: readonly string[]): Promise<string | undefined>;
  onAction(action: "mark" | "unmark" | "open" | "draft", key: string): Promise<void>;
  onActiveChange(): void;
  info(msg: string): void;
  now(): number;
}

export interface ActiveStep {
  key: string;
  anchor?: { absPath: string; line0: number };
  drift: boolean;
}

export interface WalkController {
  next(): Promise<void>;
  previous(): Promise<void>;
  goTo(key: string): Promise<void>;
  active(): ActiveStep | undefined;
  card(absPath: string, line0: number): { text: string[]; actions: string } | undefined;
  onStateChange(s: BranchState): void;
  /** The thread as a card or fallback document last showed it, while its PR is current. */
  shown(key: string): ShownThread | undefined;
}

const NO_PR = "Nimbus: no pull request with comments for this branch.";
const NONE_LEFT = "Nimbus: no review comments left on this branch.";
const REFUSED = "Nimbus: this comment's file path was refused — showing the thread.";
// Plain text: no markdown link provider runs over a reviewer's words.
const DOC_TITLE = "Review thread.txt";
const NEXT = "Next comment";
const PREVIOUS = "Previous comment";
const MARK = "Mark handled";
const UNMARK = "Mark unhandled";
const DRAFT = "Draft reply";

type Ready = Extract<BranchState, { kind: "ready" }>;
interface Walk {
  s: Ready;
  target: string;
  threads: readonly ReviewThread[];
  marks: HandledMarks;
}

function walkOf(s: BranchState, deps: WalkControllerDeps): Walk | undefined {
  const target = walkTarget(s);
  if (s.kind !== "ready" || s.pr === undefined || target === undefined) return undefined;
  const threads = s.reviews?.threads ?? [];
  if (threads.length === 0) return undefined;
  return { s, target, threads, marks: deps.marks(prKeyOf(s.forge.service, s.pr.id)) };
}

function shortPath(path: string): string {
  return (path.split(/\r?\n/)[0] ?? "").slice(0, 80);
}

function cardInput(deps: WalkControllerDeps, w: Walk, t: ReviewThread, drift: boolean): CardInput {
  const visible = visibleThreads(w.threads, w.marks, deps.showHandled());
  const at = visible.findIndex((v) => v.key === t.key);
  // A hidden active thread (just marked handled) still renders, counted as
  // one more than the visible ones and placed after the visible threads that
  // precede it in the canonical order — so position never exceeds count.
  let position = at + 1;
  let count = visible.length;
  if (at < 0) {
    const visibleKeys = new Set(visible.map((v) => v.key));
    const own = Math.max(
      w.threads.findIndex((v) => v.key === t.key),
      0,
    );
    const before = w.threads.slice(0, own);
    position = before.filter((v) => visibleKeys.has(v.key)).length + 1;
    count = visible.length + 1;
  }
  return {
    thread: t,
    position,
    count,
    state: handledState(t, w.marks),
    now: deps.now(),
    service: w.s.forge.service,
    drift,
    hasUrl: safeExternalUrl(t.root.url) !== undefined || safeExternalUrl(w.s.pr?.url) !== undefined,
    canFix: canSuggestFix(w.s.repoRoot, t),
  };
}

// The fallback document's buttons that act on the thread it shows.
const DOCUMENT_ACTIONS = new Map<string, "draft" | "mark" | "unmark">([
  [DRAFT, "draft"],
  [MARK, "mark"],
  [UNMARK, "unmark"],
]);

// Never Suggest a fix: this document is shown exactly when there is no line to diff.
function fallbackItems(input: CardInput, open: string): string[] {
  const toggle = input.state === "handled" ? UNMARK : MARK;
  return [DRAFT, toggle, ...(input.hasUrl ? [open] : []), PREVIOUS, NEXT];
}

export function createWalkController(deps: WalkControllerDeps): WalkController {
  let active: (ActiveStep & { target: string }) | undefined;
  // Each present() takes a ticket; a slower, older one must not overwrite a newer step.
  let seq = 0;
  // The step a present() is still revealing, before it commits to `active`:
  // a state change that removes it must stop it landing, just as for `active`.
  let pending: { key: string; target: string } | undefined;
  // What each thread looked like when last shown, for Mark handled (shown.ts).
  const shownByKey = new Map<string, ShownThread>();
  const remember = (w: Walk, t: ReviewThread): void => {
    if (w.s.pr === undefined) return;
    shownByKey.set(t.key, { prKey: prKeyOf(w.s.forge.service, w.s.pr.id), thread: t });
  };

  const setActive = (step: (ActiveStep & { target: string }) | undefined): void => {
    active = step;
    pending = undefined;
    deps.onActiveChange();
  };

  const fallback = async (w: Walk, t: ReviewThread, ticket: number): Promise<void> => {
    deps.presenter.clear();
    setActive({ key: t.key, drift: false, target: w.target });
    remember(w, t);
    const input = cardInput(deps, w, t, false);
    await deps.presenter.showDocument(DOC_TITLE, conversationDocument(input));
    if (ticket !== seq) return;
    const open = `Open on ${forgeLabel(w.s.forge.service)}`;
    const picked = await deps.pickAction(fallbackItems(input, open));
    if (picked === undefined || ticket !== seq) return;
    if (picked === NEXT) await next();
    else if (picked === PREVIOUS) await previous();
    else {
      const action = picked === open ? "open" : DOCUMENT_ACTIONS.get(picked);
      if (action !== undefined) await deps.onAction(action, t.key);
    }
  };

  const present = async (w: Walk, t: ReviewThread): Promise<void> => {
    seq += 1;
    const ticket = seq;
    pending = { key: t.key, target: w.target };
    const anchor = stepAnchor(w.s.repoRoot, t);
    if (anchor.kind === "none") {
      if (anchor.reason === "refused-path") deps.info(REFUSED);
      await fallback(w, t, ticket);
      return;
    }
    const line = anchor.kind === "line" ? anchor.line : 1;
    const result = await deps.presenter.reveal(anchor.absPath, line);
    if (ticket !== seq) return;
    if ("missing" in result) {
      // The editor refuses a binary file just as it does an absent one.
      const binary = await deps.looksBinary(anchor.absPath);
      if (ticket !== seq) return;
      deps.info(
        `Nimbus: ${shortPath(t.path ?? "")} ${binary ? "is a binary file" : "isn't in your checkout"} — showing the thread.`,
      );
      await fallback(w, t, ticket);
      return;
    }
    const drift =
      result.clamped || result.dirty || (t.path !== null && deps.fileChanged(w.s.repoRoot, t.path));
    setActive({
      key: t.key,
      anchor: { absPath: anchor.absPath, line0: result.line0 },
      drift,
      target: w.target,
    });
    await deps.presenter.showHover();
  };

  const move = async (dir: 1 | -1): Promise<void> => {
    const w = walkOf(deps.state(), deps);
    if (w === undefined) {
      deps.info(NO_PR);
      return;
    }
    const visible = visibleThreads(w.threads, w.marks, deps.showHandled());
    const t = step(w.threads, visible, active?.key, dir);
    if (t === undefined) {
      deps.info(NONE_LEFT);
      return;
    }
    await present(w, t);
  };

  const next = (): Promise<void> => move(1);
  const previous = (): Promise<void> => move(-1);

  return {
    next,
    previous,
    goTo: async (key) => {
      const w = walkOf(deps.state(), deps);
      const t = w?.threads.find((x) => x.key === key);
      if (w === undefined || t === undefined) return;
      await present(w, t);
    },
    active: () => {
      if (active === undefined) return undefined;
      const { target: _target, ...step } = active;
      return step;
    },
    card: (absPath, line0) => {
      const a = active;
      if (a?.anchor === undefined) return undefined;
      if (a.anchor.line0 !== line0 || !sameFile(a.anchor.absPath, absPath)) return undefined;
      const w = walkOf(deps.state(), deps);
      if (w?.target !== a.target) return undefined;
      const t = w.threads.find((x) => x.key === a.key);
      if (t === undefined) return undefined;
      remember(w, t);
      return renderCard(cardInput(deps, w, t, a.drift));
    },
    shown: (key) => shownByKey.get(key),
    onStateChange: (s) => {
      // Before any early return: a snapshot of another PR (or of none) is
      // never what a later click on this one means.
      const prKey =
        s.kind === "ready" && s.pr !== undefined ? prKeyOf(s.forge.service, s.pr.id) : undefined;
      for (const [k, v] of shownByKey) if (v.prKey !== prKey) shownByKey.delete(k);
      const survives = (x: { key: string; target: string }): boolean =>
        walkTarget(s) === x.target &&
        s.kind === "ready" &&
        (s.reviews?.threads ?? []).some((t) => t.key === x.key);
      // A reveal still in flight (a first step has no `active` yet) must not
      // land under a target or on a thread that is gone either.
      if (pending !== undefined && !survives(pending)) {
        seq += 1;
        pending = undefined;
      }
      if (active === undefined || survives(active)) return;
      seq += 1; // an in-flight reveal must not resurrect a cleared step
      pending = undefined;
      active = undefined;
      deps.presenter.clear();
      deps.onActiveChange();
    },
  };
}
