import type { BriefingRun, BriefingStatusResult } from "@nimbus-dev/client";
import { jsonRpcErrorCode } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { errMsg } from "../logging.js";
import { plainLine } from "../markdown-text.js";
import type { UnsupportedLatch } from "../rpc-errors.js";
import { type BriefingClientLike, classifyBriefingError, latchedBriefing } from "./client.js";
import { briefingPickItems } from "./pick.js";
import { briefingTitle, lastRunSucceeded, noRunMessage, renderBriefing } from "./render.js";

// Show Morning Briefing and Show Earlier Briefings…, over injected deps. Both
// only read the Gateway's stored runs: nothing here runs a briefing, polls, or
// reaches a model. Only the read sits in a try; render and open run after it, so
// a render failure never offers Retry. No `vscode`.

export const LATEST_PROGRESS = "Reading the briefing…";
export const LIST_PROGRESS = "Reading the briefings…";
export const LIST_LIMIT = 30;

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const CONNECTION_CHANGED = "The Gateway connection changed; run the command again.";
const BAD_SHAPE = "The Gateway sent a briefing reply this editor cannot read.";
const NO_RUN = "No briefing has run yet.";
const RETRY = "Retry";
const NOTIFY_MAX = 80;

type Method = "briefing.latest" | "briefing.list" | "briefing.get" | "briefing.status";

export interface BriefingCommandDeps extends CommandUi {
  client(): BriefingClientLike | undefined;
  latch: UnsupportedLatch;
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

export function createBriefingCommands(deps: BriefingCommandDeps): {
  showLatest(): Promise<void>;
  showEarlier(): Promise<void>;
} {
  function logFailure(method: Method, e: unknown): void {
    const code = jsonRpcErrorCode(e);
    deps.log.info(`${method} failed (code ${code === undefined ? "none" : code})`);
  }

  /** The status read, whose failure only drops the status lines. */
  async function readStatus(c: BriefingClientLike): Promise<BriefingStatusResult | undefined> {
    try {
      return await c.briefingStatus();
    } catch (e) {
      logFailure("briefing.status", e);
      return undefined;
    }
  }

  /**
   * The client to read through, or undefined once the reason there is none has
   * been said: the latch, no connection, or `origin` (the client a picked id
   * came from) replaced, so the id is not re-sent to another Gateway.
   */
  function ready(origin: BriefingClientLike | undefined): BriefingClientLike | undefined {
    const latched = latchedBriefing(deps.latch);
    if (latched !== undefined) {
      void deps.warn(latched);
      return undefined;
    }
    const c = deps.client();
    if (c === undefined) {
      void deps.info(NOT_CONNECTED);
      return undefined;
    }
    if (origin !== undefined && c !== origin) {
      void deps.warn(CONNECTION_CHANGED);
      return undefined;
    }
    return c;
  }

  /** A failed read through `c`: say so, and decide whether to read again. */
  async function onFailure(
    method: Method,
    c: BriefingClientLike,
    e: unknown,
  ): Promise<{ kind: "notFound" } | { kind: "stop" } | { kind: "retry" }> {
    // An answer from a connection that has since been replaced says
    // nothing about this one: neither latch it nor re-send there.
    const current = deps.client();
    if (current !== c) {
      if (current === undefined) void deps.info(NOT_CONNECTED);
      else void deps.warn(CONNECTION_CHANGED);
      return { kind: "stop" };
    }
    logFailure(method, e);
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
    method: Method,
    progress: string,
    origin: BriefingClientLike | undefined,
    call: (c: BriefingClientLike) => Promise<T>,
  ): Promise<Read<T>> {
    for (;;) {
      const c = ready(origin);
      if (c === undefined) return { kind: "stop" };
      try {
        return { kind: "ok", value: await deps.withProgress(progress, () => call(c)), client: c };
      } catch (e) {
        const f = await onFailure(method, c, e);
        if (f.kind !== "retry") return f;
      }
    }
  }

  /** Whether `r` is a reply; a run no longer stored is said here. */
  function settled<T>(r: Read<T>): r is Extract<Read<T>, { kind: "ok" }> {
    if (r.kind === "notFound") void deps.warn(noLongerStored(undefined));
    return r.kind === "ok";
  }

  /** Render and open, after the read: a failure here is not a failed read. */
  async function present(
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

  async function showLatest(): Promise<void> {
    const r = await read("briefing.latest", LATEST_PROGRESS, undefined, async (c) => {
      const [latest, status] = await Promise.all([
        c.briefingLatest().then(
          (v) => ({ ok: true as const, v }),
          (e: unknown) => ({ ok: false as const, e }),
        ),
        readStatus(c),
      ]);
      if (!latest.ok) throw latest.e;
      return { run: latest.v?.run, status };
    });
    if (!settled(r)) return;
    const { status } = r.value;
    let { run } = r.value;
    // The two reads ran side by side, so a run that finished between them
    // leaves `latest` empty while `status` records it. Read once more, through
    // the same client; if it is still empty, noRunMessage agrees with the status.
    if (run === null && lastRunSucceeded(status)) {
      const again = await read("briefing.latest", LATEST_PROGRESS, r.client, async (c) => {
        const latest = await c.briefingLatest();
        return latest?.run;
      });
      if (!settled(again)) return;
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
    await present(run, status, true);
  }

  async function showEarlier(): Promise<void> {
    for (;;) {
      const listed = await read("briefing.list", LIST_PROGRESS, undefined, (c) =>
        c.briefingList({ limit: LIST_LIMIT }),
      );
      if (listed.kind === "notFound") {
        void deps.warn(noLongerStored(undefined));
        return;
      }
      if (listed.kind !== "ok") return;
      const items = briefingPickItems(listed.value?.runs ?? []);
      if (items.length === 0) {
        void deps.info(NO_RUN);
        return;
      }
      const picked = await deps.pick(items, { placeHolder: "Pick a briefing" });
      if (picked === undefined) return;
      let status: BriefingStatusResult | undefined;
      const got = await read("briefing.get", LATEST_PROGRESS, listed.client, async (c) => {
        const [run, s] = await Promise.all([
          c.briefingGet(picked.runId).then(
            (v) => ({ ok: true as const, v }),
            (e: unknown) => ({ ok: false as const, e }),
          ),
          readStatus(c),
        ]);
        status = s;
        if (!run.ok) throw run.e;
        return run.v?.run;
      });
      if (got.kind === "notFound") {
        // Not awaited: the pick reopens now, not when the message is dismissed.
        void deps.info(noLongerStored(status));
        continue;
      }
      if (got.kind !== "ok") return;
      if (got.value === undefined) {
        void deps.error(BAD_SHAPE);
        return;
      }
      await present(got.value, status, false);
      return;
    }
  }

  return { showLatest, showEarlier };
}
