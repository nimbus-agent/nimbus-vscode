import { GatewayProofError } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";
import {
  type ConnectorOutcome,
  describeOutcome,
  fromGated,
  fromOk,
  fromThrown,
  fromThrownGated,
  fromThrownSignIn,
} from "../../src/connectors/outcome.js";

describe("the four wire shapes", () => {
  test("ok:true is applied", () => {
    expect(fromOk({ ok: true }, "sync started")).toEqual({
      kind: "applied",
      detail: "sync started",
    });
  });

  test("ok:false is a failure, not a denial", () => {
    expect(fromOk({ ok: false })).toEqual({
      kind: "failed",
      message: "The Gateway did not apply the change.",
    });
  });

  test("a resolved GatedRejection is denied, carrying the Gateway's reason verbatim", () => {
    expect(fromGated({ status: "rejected", reason: "consent request expired" }, () => "")).toEqual({
      kind: "denied",
      reason: "consent request expired",
    });
  });

  test("a resolved approval is applied", () => {
    expect(
      fromGated(
        { ok: true, itemsDeleted: 1204, vaultKeysRemoved: ["github/pat"] },
        (r) => `${r.itemsDeleted} items deleted`,
      ),
    ).toEqual({ kind: "applied", detail: "1204 items deleted" });
  });

  test("an approval with nothing to add carries no detail, rather than an empty one", () => {
    // "Removing github: done" — not "Removing github: done · " with a dangling
    // separator from an empty detail string.
    const outcome = fromGated({ ok: true }, () => "");
    expect(outcome).toEqual({ kind: "applied" });
    expect("detail" in outcome).toBe(false);
  });

  test("a thrown denial is denied — reindex rejects where the others resolve", () => {
    expect(fromThrown(new Error("HITL denied: owner rejected the request"))).toEqual({
      kind: "denied",
      reason: "HITL denied: owner rejected the request",
    });
  });

  test("the Gateway's own wording for a rejected re-index is a denial", () => {
    expect(fromThrownGated(new Error("User declined consent gate."))).toEqual({
      kind: "denied",
      reason: "User declined consent gate.",
    });
  });

  test("'declined' with no consent word is still a failure", () => {
    expect(fromThrown(new Error("connection declined by host")).kind).toBe("failed");
  });

  test("a thrown transport error is a failure", () => {
    expect(fromThrown(new Error("socket hang up"))).toEqual({
      kind: "failed",
      message: "socket hang up",
    });
  });

  test("a non-Error rejection still yields a message", () => {
    expect(fromThrown("boom")).toEqual({ kind: "failed", message: "boom" });
  });

  test("a generic permission error is a failure, not a denial", () => {
    expect(fromThrown(new Error("EACCES: permission denied"))).toEqual({
      kind: "failed",
      message: "EACCES: permission denied",
    });
  });

  test("a proxy rejection without consent context is a failure", () => {
    expect(fromThrown(new Error("upstream request rejected by proxy"))).toEqual({
      kind: "failed",
      message: "upstream request rejected by proxy",
    });
  });

  test("a consent expiry is denied even without other context", () => {
    expect(fromThrown(new Error("consent request expired"))).toEqual({
      kind: "denied",
      reason: "consent request expired",
    });
  });

  test("an explicit 'not approved' phrase is denied", () => {
    expect(fromThrown(new Error("the change was not approved"))).toEqual({
      kind: "denied",
      reason: "the change was not approved",
    });
  });
});

describe("describeOutcome", () => {
  test("a denial reads as a decision, never as a breakage", () => {
    const denied: ConnectorOutcome = { kind: "denied", reason: "consent request expired" };
    const text = describeOutcome("Removing", "github", denied);
    expect(text).toBe("Removing github was not approved: consent request expired");
    expect(text.toLowerCase()).not.toContain("failed");
    expect(text.toLowerCase()).not.toContain("error");
  });

  test("an applied outcome names what changed", () => {
    expect(
      describeOutcome("Removing", "github", { kind: "applied", detail: "1204 items deleted" }),
    ).toBe("Removing github: done — 1204 items deleted");
  });

  test("an applied outcome with no detail still reads cleanly", () => {
    expect(describeOutcome("Pausing", "github", { kind: "applied" })).toBe("Pausing github: done");
  });

  test("a failure says so", () => {
    expect(
      describeOutcome("Syncing", "github", { kind: "failed", message: "socket hang up" }),
    ).toBe("Syncing github failed: socket hang up");
  });
});

describe("denial detection stays linear in the message length", () => {
  // The pattern this replaced paired two `(?=.*\b…\b)` lookaheads. `test`
  // retries every start offset and each retry re-scanned the rest of the line,
  // so the cost grew with the SQUARE of the length — measured at four times
  // the cost for every doubling of the input. No correctness assertion can
  // see backtracking; only a clock can, which is why this test is wall-clock
  // bounded.
  //
  // Both ends of the budget are measured, and they are measured very
  // differently, so both are quoted rather than folded into one ratio.
  // Reverting the fix and re-running THIS test pins the upper end: it reports
  // 4.85s, i.e. ~10x the budget. (A standalone run of the same input on a
  // colder path measured 9.8s and 22.4s; the in-process 4.85s is the
  // conservative number and the one to trust.) The lower end is the passing
  // run: ~1.6ms at its slowest, cold. So the budget sits ~300x above a
  // healthy run and ~10x below the regression it exists to catch — room for
  // a loaded CI runner, without letting the regression through.
  test("a ~120 KB non-matching message is classified well inside a wall-clock budget", () => {
    const message = `denied ${"a ".repeat(60_000)}`;
    const started = performance.now();
    const outcome = fromThrown(new Error(message));
    const elapsed = performance.now() - started;
    expect(outcome.kind).toBe("failed");
    expect(elapsed).toBeLessThan(500);
  });

  // The lookaheads could never span a line terminator, because `.` does not
  // match one. Splitting the check into separate patterns must not quietly
  // widen it into a whole-message search.
  test("a denial word and a consent word on DIFFERENT lines is not a denial", () => {
    const message = "upstream rejected\nawaiting owner approval elsewhere";
    expect(fromThrown(new Error(message))).toEqual({ kind: "failed", message });
  });

  test("both halves on ONE line of a multi-line message is still a denial", () => {
    const message = "request failed\nHITL: owner denied the request\n  at connectorReindex";
    expect(fromThrown(new Error(message))).toEqual({ kind: "denied", reason: message });
  });
});

// --- A gated call the Gateway did not answer -------------------------------
// The Gateway refuses an unanswered prompt before the request times out, so a
// timeout means it did not answer at all, or an approved change is still running.
describe("fromThrownGated", () => {
  test("an IPC timeout on a gated call is not reported as a failure", () => {
    const o = fromThrownGated(new Error("IPC request timed out after 135000ms: connector.addMcp"));
    expect(o.kind).toBe("unreachable");
  });

  test("it says the change may be running, and sends the user to look first", () => {
    const o = fromThrownGated(new Error("IPC request timed out after 135000ms: connector.remove"));
    expect(describeOutcome("Removing", "gmail", o)).toBe(
      "Removing gmail: no answer from the Gateway yet. If you approved it, it may still be " +
        "running. Check the Connectors view before you try again.",
    );
  });

  test("the Gateway's refusal of an unanswered prompt is a decision", () => {
    const o = fromThrownGated(new Error("the approval prompt timed out"));
    expect(o.kind).toBe("denied");
  });

  test("a genuine fault on a gated call is still a failure", () => {
    const o = fromThrownGated(new Error("ENOENT: socket is gone"));
    expect(o.kind).toBe("failed");
  });

  test("a real denial on a gated call is still a denial", () => {
    const o = fromThrownGated(new Error("consent denied by the owner"));
    expect(o.kind).toBe("denied");
  });

  test("the ungated classifier is unchanged — a timeout there is a plain failure", () => {
    expect(fromThrown(new Error("IPC request timed out after 30000ms: connector.sync")).kind).toBe(
      "failed",
    );
  });
});

describe("fromThrownSignIn", () => {
  test("a timeout says the sign-in may still be open, not that it failed", () => {
    const o = fromThrownSignIn(new Error("IPC request timed out after 135000ms: connector.auth"));
    expect(describeOutcome("Authenticating", "gmail", o)).toBe(
      "Authenticating gmail: not finished yet. The sign-in may still be open in your browser. " +
        "The Gateway gives it 5 minutes in all, so finish it soon. Then check the Connectors " +
        "view; if gmail is not set up, try again.",
    );
  });

  test("any other rejection is still a failure", () => {
    expect(fromThrownSignIn(new Error("socket hang up"))).toEqual({
      kind: "failed",
      message: "socket hang up",
    });
  });
});

describe("an abandoned wait", () => {
  test("never says the request can be answered somewhere else", () => {
    const text = describeOutcome("Removing", "gmail", { kind: "abandoned" });
    expect(text).toContain("stopped waiting");
    expect(text).toContain("not cancelled");
    expect(text).not.toContain("elsewhere");
  });
});

describe("a gateway proof failure (@nimbus-dev/client 0.20: connectorAuth proves the gateway first)", () => {
  test("is a failure carrying the client's message, never read as a consent denial", () => {
    for (const kind of ["refused", "impostor", "outdated", "key-missing", "no-answer"] as const) {
      const e = new GatewayProofError(kind);
      expect(fromThrown(e)).toEqual({ kind: "failed", message: e.message });
    }
  });
});
