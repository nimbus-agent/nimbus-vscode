import type { HitlRequest } from "@nimbus-dev/client";

export type HitlDecision = "approve" | "reject";

/** What a notification or a dialog came back with; `undefined` is closed without an answer. */
export type HitlAnswer = HitlDecision | "details" | undefined;

/**
 * How long the Gateway waits for an answer (its `OWNER_PROMPT_TIMEOUT_MS`). It does not say when it
 * stops waiting, so a question is no longer counted as pending after this long. An answer given
 * later is sent all the same: whether it still counts is the Gateway's to say.
 */
const GATEWAY_WAITS_MS = 120_000;

export interface HitlRouterDeps {
  chatPanelVisibleAndFocused(): boolean;
  streamRegistered(streamId: string): boolean;
  /**
   * Resolves once work already queued has run. A request reaches the router and
   * the panel's own stream at the same moment, and the panel registers the stream
   * only as it reads that event, so asking sooner would miss it.
   */
  settle(): Promise<void>;
  showInline(req: HitlRequest): Promise<HitlDecision | undefined>;
  showToast(req: HitlRequest): Promise<HitlAnswer>;
  showModal(req: HitlRequest): Promise<HitlAnswer>;
  /** Opens the whole request to read. It decides nothing, and must not reject. */
  openDetails(req: HitlRequest): Promise<void>;
  /** An answer was given to a question answered before, on a notification that outlived it. */
  alreadyAnswered(): void;
  /**
   * A type-to-confirm request: the person must TYPE `req.confirmText`. Resolves with exactly
   * what they typed, or `undefined` if they dismissed the box. Never pre-filled, never
   * compared here: the Gateway decides.
   */
  askTyped(req: HitlRequest): Promise<string | undefined>;
  /** `typed` is set only for a type-to-confirm approval, and is sent unchanged. */
  sendResponse(requestId: string, decision: HitlDecision, typed?: string): Promise<void>;
  onCountChange(count: number): void;
  alwaysModal(): boolean;
}

export interface HitlRouter {
  handle(req: HitlRequest): Promise<void>;
  snapshot(): HitlRequest[];
  /**
   * Asks the longest-waiting question again, as a dialog. False when there is none to ask here:
   * one in the chat panel or in an input box is still on the screen.
   */
  askPending(): Promise<boolean>;
}

interface Pending {
  req: HitlRequest;
  /** Asked in a notification or a dialog, which can be closed or overlooked. */
  inWindow: boolean;
  dialogOpen: boolean;
  /** The first answer counts, wherever it was given. */
  answered: boolean;
  timer: ReturnType<typeof setTimeout>;
}

export function createHitlRouter(deps: HitlRouterDeps): HitlRouter {
  const pending = new Map<string, Pending>();
  // Typed prompts are shown ONE AT A TIME. VS Code has a single quick input: opening a second
  // box replaces the first, which then resolves as dismissed, and a dismissed typed prompt is a
  // rejection. Without this queue a second request arriving mid-prompt would reject the first
  // although the person never dismissed it.
  let typedQueue: Promise<unknown> = Promise.resolve();
  const askTypedInTurn = (req: HitlRequest): Promise<string | undefined> => {
    const turn = typedQueue.then(() => deps.askTyped(req));
    // The queue moves on whether this prompt was answered, dismissed or failed.
    typedQueue = turn.catch(() => undefined);
    return turn;
  };

  const emitCount = (): void => {
    deps.onCountChange(pending.size);
  };

  const settle = (entry: Pending): void => {
    clearTimeout(entry.timer);
    if (pending.delete(entry.req.requestId)) emitCount();
  };

  const add = (req: HitlRequest): Pending => {
    const entry: Pending = {
      req,
      inWindow: false,
      dialogOpen: false,
      answered: false,
      timer: setTimeout(() => settle(entry), GATEWAY_WAITS_MS),
    };
    pending.set(req.requestId, entry);
    emitCount();
    return entry;
  };

  /** Asks until there is an answer or the question is closed; closed, it stays pending. */
  const askInWindow = async (
    entry: Pending,
    show: (req: HitlRequest) => Promise<HitlAnswer>,
  ): Promise<void> => {
    entry.inWindow = true;
    let answer = await show(entry.req);
    while (answer === "details" && !entry.answered) {
      await deps.openDetails(entry.req);
      // Answered elsewhere while they opened: there is nothing left to ask.
      if (entry.answered) return;
      // A notification whichever surface asked: a dialog would cover the details.
      answer = await deps.showToast(entry.req);
    }
    if (answer === undefined) return;
    if (entry.answered || answer === "details") {
      deps.alreadyAnswered();
      return;
    }
    entry.answered = true;
    settle(entry);
    await deps.sendResponse(entry.req.requestId, answer);
  };

  const askTypedConfirm = async (req: HitlRequest): Promise<void> => {
    const typed = await askTypedInTurn(req);
    await (typed === undefined
      ? deps.sendResponse(req.requestId, "reject")
      : deps.sendResponse(req.requestId, "approve", typed));
  };

  const handleOne = async (req: HitlRequest): Promise<void> => {
    if (pending.has(req.requestId)) return;
    const entry = add(req);
    try {
      // A type-to-confirm request has ONE surface: the input box. No inline card, toast or
      // modal button can approve it, and nothing here ever answers it on the person's behalf.
      if (req.confirmText !== undefined) {
        await askTypedConfirm(req);
        return;
      }
      if (typeof req.streamId === "string") await deps.settle();
      const useInline =
        typeof req.streamId === "string" &&
        deps.streamRegistered(req.streamId) &&
        deps.chatPanelVisibleAndFocused();
      if (useInline) {
        const decision = await deps.showInline(req);
        if (decision !== undefined) await deps.sendResponse(req.requestId, decision);
        return;
      }
      await askInWindow(entry, deps.alwaysModal() ? deps.showModal : deps.showToast);
    } finally {
      // One closed without an answer still waits at the Gateway: the status bar brings it back.
      if (!entry.inWindow) settle(entry);
    }
  };

  const askPending = async (): Promise<boolean> => {
    const waiting = Array.from(pending.values()).filter((entry) => entry.inWindow);
    const entry = waiting[0];
    if (entry === undefined) return false;
    if (waiting.some((other) => other.dialogOpen)) return true;
    entry.dialogOpen = true;
    try {
      await askInWindow(entry, async (req) => {
        const answer = await deps.showModal(req);
        entry.dialogOpen = false;
        return answer;
      });
    } finally {
      entry.dialogOpen = false;
    }
    return true;
  };

  return {
    handle: handleOne,
    snapshot: () => Array.from(pending.values(), (entry) => entry.req),
    askPending,
  };
}
