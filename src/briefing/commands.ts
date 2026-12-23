import type { BriefingRun, BriefingStatusResult } from "@nimbus-dev/client";
import { jsonRpcErrorCode } from "@nimbus-dev/client";
import { clientStillFrom, connectionReplaced, RETRY } from "../command-read.js";
import type { CommandUi } from "../command-ui.js";
import { errMsg } from "../logging.js";
import { plainLine } from "../markdown-text.js";
import type { UnsupportedLatch } from "../rpc-errors.js";
import { type BriefingClientLike, classifyBriefingError, latchedBriefing } from "./client.js";
import { briefingPickItems } from "./pick.js";
import { briefingTitle, lastRunSucceeded, noRunMessage, renderBriefing } from "./render.js";

// Show Morning Briefing, Show Earlier Briefings… and the notice that one is
// ready, over injected deps. All only read the Gateway's stored runs: nothing here runs a briefing, polls, or
// reaches a model. Only the read sits in a try; render and open run after it, so
// a render failure never offers Retry. No `vscode`.

export const LATEST_PROGRESS = "Reading the briefing…";
export const LIST_PROGRESS = "Reading the briefings…";
export const LIST_LIMIT = 30;
export const READY = "Your morning briefing is ready.";
export const SHOW = "Show";

const CONNECTION_CHANGED = "The Gateway connection changed; run the command again.";
const BAD_SHAPE = "The Gateway sent a briefing reply this editor cannot read.";
const NO_RUN = "No briefing has run yet.";
const NOTIFY_MAX = 80;

type Method = "briefing.latest" | "briefing.list" | "briefing.get" | "briefing.status";

export interface BriefingCommandDeps extends CommandUi {
  client(): BriefingClientLike | undefined;
  latch: UnsupportedLatch;
  /** Whether a briefing that lands may raise a notice; read each time one does. */
  notify(): boolean;
}

type Read<T> =
  | { kind: "ok"; value: T; client: BriefingClientLike }
  | { kind: "notFound" }
  | { kind: "stop" };

function noLongerStored(status: BriefingStatusResult | undefined): string {
  const days: unknown = status?.retentionDays;
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1) {
    return "That briefing is no longer stored.";
  }
  const unit = days === 1 ? "day" : "days";
  return `That briefing is no longer stored; the Gateway keeps briefings for ${days} ${unit}.`;
}

function logFailure(deps: BriefingCommandDeps, method: Method, e: unknown): void {
  const code = jsonRpcErrorCode(e);
  deps.log.info(`${method} failed (code ${code ?? "none"})`);
}

/** The status read, whose failure only drops the status lines. */
async function readStatus(
  deps: BriefingCommandDeps,
  c: BriefingClientLike,
): Promise<BriefingStatusResult | undefined> {
  try {
    return await c.briefingStatus();
  } catch (e) {
    logFailure(deps, "briefing.status", e);
    return undefined;
  }
}

/** A failed read through `c`: say so, and decide whether to read again. */
async function onFailure(
  deps: BriefingCommandDeps,
  method: Method,
  c: BriefingClientLike,
  e: unknown,
): Promise<{ kind: "notFound" } | { kind: "stop" } | { kind: "retry" }> {
  // Neither latch nor re-send on an answer from a connection since replaced.
  if (connectionReplaced(deps, c, CONNECTION_CHANGED)) return { kind: "stop" };
  logFailure(deps, method, e);
  const f = classifyBriefingError(e, deps.latch, deps.log);
  switch (f.kind) {
    case "unsupported":
      void deps.warn(f.message);
      return { kind: "stop" };
    case "notFound":
      return { kind: "notFound" };
    case "failed": {
      const message = `Nimbus could not read the briefing: ${plainLine(f.message, NOTIFY_MAX)}`;
      const choice = await deps.error(message, RETRY);
      return choice === RETRY ? { kind: "retry" } : { kind: "stop" };
    }
  }
}

/** One read, with the latch, the connection check and Retry. Only the call sits in the try. */
async function read<T>(
  deps: BriefingCommandDeps,
  method: Method,
  progress: string,
  origin: BriefingClientLike | undefined,
  call: (c: BriefingClientLike) => Promise<T>,
): Promise<Read<T>> {
  for (;;) {
    const c = clientStillFrom(deps, latchedBriefing(deps.latch), origin, CONNECTION_CHANGED);
    if (c === undefined) return { kind: "stop" };
    try {
      return { kind: "ok", value: await deps.withProgress(progress, () => call(c)), client: c };
    } catch (e) {
      const f = await onFailure(deps, method, c, e);
      if (f.kind !== "retry") return f;
    }
  }
}

/** Whether `r` is a reply; a run no longer stored is said here. */
function settled<T>(deps: BriefingCommandDeps, r: Read<T>): r is Extract<Read<T>, { kind: "ok" }> {
  if (r.kind === "notFound") void deps.warn(noLongerStored(undefined));
  return r.kind === "ok";
}

/** Render and open, after the read: a failure here is not a failed read. */
async function present(
  deps: BriefingCommandDeps,
  run: BriefingRun,
  status: BriefingStatusResult | undefined,
  laterRunLine: boolean,
): Promise<void> {
  try {
    const body = renderBriefing(run, status, { now: deps.now(), laterRunLine });
    await deps.open(briefingTitle(run.firedAt), body);
  } catch (e) {
    deps.log.error("briefing arrived but the tab could not be shown");
    void deps.error(
      `The briefing arrived but could not be shown: ${plainLine(errMsg(e), NOTIFY_MAX)}`,
    );
  }
}

/** A read's outcome held as a value, so the status read beside it is not lost to its throw. */
function held<V>(call: Promise<V>): Promise<{ ok: true; v: V } | { ok: false; e: unknown }> {
  return call.then(
    (v) => ({ ok: true as const, v }),
    (e: unknown) => ({ ok: false as const, e }),
  );
}

async function showLatest(deps: BriefingCommandDeps): Promise<void> {
  const r = await read(deps, "briefing.latest", LATEST_PROGRESS, undefined, async (c) => {
    const [latest, status] = await Promise.all([held(c.briefingLatest()), readStatus(deps, c)]);
    if (!latest.ok) throw latest.e;
    return { run: latest.v?.run, status };
  });
  if (!settled(deps, r)) return;
  const { status } = r.value;
  let { run } = r.value;
  // The two reads ran side by side, so a run that finished between them
  // leaves `latest` empty while `status` records it. Read once more, through
  // the same client; if it is still empty, noRunMessage agrees with the status.
  if (run === null && lastRunSucceeded(status)) {
    const again = await read(deps, "briefing.latest", LATEST_PROGRESS, r.client, async (c) => {
      const latest = await c.briefingLatest();
      return latest?.run;
    });
    if (!settled(deps, again)) return;
    run = again.value;
  }
  if (run === undefined) {
    void deps.error(BAD_SHAPE);
    return;
  }
  if (run === null) {
    void deps.info(noRunMessage(status, deps.now()));
    return;
  }
  await present(deps, run, status, true);
}

/**
 * One picked run from the Gateway that listed it. "gone" sends the user back to
 * the pick; "done" means it was shown, or the user has been told why not.
 */
async function showRun(
  deps: BriefingCommandDeps,
  origin: BriefingClientLike,
  runId: string,
): Promise<"gone" | "done"> {
  let status: BriefingStatusResult | undefined;
  const got = await read(deps, "briefing.get", LATEST_PROGRESS, origin, async (c) => {
    const [run, s] = await Promise.all([held(c.briefingGet(runId)), readStatus(deps, c)]);
    status = s;
    if (!run.ok) throw run.e;
    return run.v?.run;
  });
  if (got.kind === "notFound") {
    // Not awaited: the pick reopens now, not when the message is dismissed.
    void deps.info(noLongerStored(status));
    return "gone";
  }
  if (got.kind !== "ok") return "done";
  if (got.value === undefined) void deps.error(BAD_SHAPE);
  else await present(deps, got.value, status, false);
  return "done";
}

async function showEarlier(deps: BriefingCommandDeps): Promise<void> {
  for (;;) {
    const listed = await read(deps, "briefing.list", LIST_PROGRESS, undefined, (c) =>
      c.briefingList({ limit: LIST_LIMIT }),
    );
    if (!settled(deps, listed)) return;
    const items = briefingPickItems(listed.value?.runs ?? []);
    if (items.length === 0) {
      void deps.info(NO_RUN);
      return;
    }
    const picked = await deps.pick(items, { placeHolder: "Pick a briefing" });
    if (picked === undefined) return;
    if ((await showRun(deps, listed.client, picked.runId)) === "done") return;
  }
}

export function createBriefingCommands(deps: BriefingCommandDeps): {
  showLatest(): Promise<void>;
  showEarlier(): Promise<void>;
  /** A briefing has landed: offer it when the user asked to be told. */
  onReady(): Promise<void>;
} {
  let noticeOpen = false;
  return {
    showLatest: () => showLatest(deps),
    showEarlier: () => showEarlier(deps),
    onReady: async () => {
      // A second briefing adds nothing to an open notice: Show reads the latest.
      if (noticeOpen || !deps.notify()) return;
      noticeOpen = true;
      let choice: string | undefined;
      try {
        choice = await deps.info(READY, SHOW);
      } finally {
        noticeOpen = false;
      }
      if (choice === SHOW) await showLatest(deps);
    },
  };
}
