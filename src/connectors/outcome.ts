import type { GatedRejection } from "@nimbus-dev/client";

import { errMsg } from "../logging.js";

/**
 * One outcome for twelve RPCs that report failure four different ways:
 * `{ok:false}` resolves, a consent denial RESOLVES as GatedRejection for
 * addMcp/remove but REJECTS for a full reindex, and a real error rejects.
 * `denied` is a decision, not a breakage — the distinction the wording relies on.
 */
export type ConnectorOutcome =
  | { kind: "applied"; detail?: string }
  | { kind: "denied"; reason: string }
  | { kind: "failed"; message: string }
  // The Gateway did not answer a gated call in time. See `fromThrownGated`.
  | { kind: "unreachable" }
  // A browser sign-in outlasted the request. See `fromThrownSignIn`.
  | { kind: "signing-in" }
  // The user stopped waiting. The request is not cancelled.
  | { kind: "abandoned" };

// Whether a REJECTED promise is a consent denial rather than a fault. Only the
// full-depth reindex path can produce one, and the client gives us no code to
// key on, so this is a heuristic over the message — deliberately conservative,
// biased to "failed": mislabelling a genuine error as a denial would invent a
// user decision; a real denial misread as a failure still carries the Gateway's
// reason verbatim. Bare "denied", "rejected" or "declined" match only with
// consent-domain context (consent/HITL/approval/owner), or accept standalone
// "not approved". A rejected re-index reads "User declined consent gate.".
// Not yet calibrated against a running Gateway — that is pending, in the F5
// pass this surface has not had yet.
//
// Three independent literal alternations, never one regex with lookaheads. The
// pattern this replaced paired two `(?=.*\b…\b)` lookaheads, and `test` retries
// every start offset: each retry re-scanned the remainder of the line, so the
// cost grew with the SQUARE of the message length. A 120 KB rejection message —
// a stack trace, a proxy body echoed back — took ~10s to classify and blocked
// the extension host for all of it. Each pattern below is a bounded literal
// alternation: linear, with no ambiguity to backtrack over.
const NOT_APPROVED = /\bnot approved\b/i;
const DENIAL_WORD = /\b(?:denied|rejected|declined|expired|timed out)\b/i;
const CONSENT_WORD = /\b(?:consent|HITL|approval|owner)\b/i;

// The two halves must meet on the SAME line, which is exactly what the
// lookaheads enforced: `.` never matches a line terminator, so a "rejected" on
// one line and an "approval" on another was never evidence of one denial, and
// must not become one now. These four are precisely the terminators `.`
// excludes in JavaScript.
const LINE_TERMINATOR = /[\n\r\u2028\u2029]/;

function isDenial(message: string): boolean {
  if (NOT_APPROVED.test(message)) return true;
  for (const line of message.split(LINE_TERMINATOR)) {
    if (DENIAL_WORD.test(line) && CONSENT_WORD.test(line)) return true;
  }
  return false;
}

export function fromOk(r: { ok: boolean }, detail?: string): ConnectorOutcome {
  if (!r.ok) return { kind: "failed", message: "The Gateway did not apply the change." };
  return detail === undefined ? { kind: "applied" } : { kind: "applied", detail };
}

export function fromGated<T extends { ok: true }>(
  r: T | GatedRejection,
  detail: (ok: T) => string,
): ConnectorOutcome {
  // Narrow on "status" exactly as the client's JSDoc instructs.
  if ("status" in r) return { kind: "denied", reason: r.reason };
  const text = detail(r);
  return text === "" ? { kind: "applied" } : { kind: "applied", detail: text };
}

export function fromThrown(e: unknown): ConnectorOutcome {
  const message = errMsg(e);
  return isDenial(message) ? { kind: "denied", reason: message } : { kind: "failed", message };
}

// The transport's own wording when a call goes unanswered. Matched as a plain
// literal — no alternation, nothing to backtrack over.
const IPC_TIMEOUT = "ipc request timed out";

const isIpcTimeout = (message: string): boolean => message.toLowerCase().includes(IPC_TIMEOUT);

/**
 * `fromThrown` for the THREE HITL-gated calls only: addMcp, remove, and a
 * full-depth reindex.
 *
 * The Gateway refuses a prompt nobody answers after 120 s, and the request
 * timeout is longer (`REQUEST_TIMEOUT_MS`), so that refusal arrives as an answer
 * and reads as a decision. A transport timeout on one of these calls therefore
 * means either that the Gateway did not answer at all, or that an approved
 * change is still running. The wording must be true in both cases. This is kept
 * OUT of `fromThrown` deliberately: the other calls ask for no approval.
 *
 * A genuine denial is still checked first: an expired prompt arrives with
 * "timed out" in it, and that IS an answer, unlike this.
 */
export function fromThrownGated(e: unknown): ConnectorOutcome {
  const message = errMsg(e);
  if (isDenial(message)) return { kind: "denied", reason: message };
  if (isIpcTimeout(message)) return { kind: "unreachable" };
  return { kind: "failed", message };
}

/**
 * `fromThrown` for a sign-in in the browser only. The Gateway gives it five
 * minutes, longer than the request timeout, so a timeout here is no failure.
 */
export function fromThrownSignIn(e: unknown): ConnectorOutcome {
  return isIpcTimeout(errMsg(e)) ? { kind: "signing-in" } : fromThrown(e);
}

/** `verb` is the gerund of the action: "Removing", "Pausing", "Syncing". */
export function describeOutcome(verb: string, serviceId: string, o: ConnectorOutcome): string {
  switch (o.kind) {
    case "applied":
      return o.detail === undefined
        ? `${verb} ${serviceId}: done`
        : `${verb} ${serviceId}: done — ${o.detail}`;
    case "denied":
      return `${verb} ${serviceId} was not approved: ${o.reason}`;
    case "failed":
      return `${verb} ${serviceId} failed: ${o.message}`;
    case "unreachable":
      // Claims no decision, and not that nothing happened: it may still be running.
      return (
        `${verb} ${serviceId}: no answer from the Gateway yet. If you approved it, it may ` +
        `still be running. Check the Connectors view before you try again.`
      );
    case "signing-in":
      return (
        `${verb} ${serviceId}: not finished yet. The sign-in may still be open in your browser. ` +
        `The Gateway gives it 5 minutes in all, so finish it soon. Then check the Connectors ` +
        `view; if ${serviceId} is not set up, try again.`
      );
    case "abandoned":
      // Only the wait ends. The prompt is this connection's, so only this window can answer it.
      return (
        `${verb} ${serviceId}: stopped waiting. The request is not cancelled: if you approve ` +
        `it, or already did, the change is still applied. Unanswered, the Gateway refuses it ` +
        `after 2 minutes.`
      );
  }
}
