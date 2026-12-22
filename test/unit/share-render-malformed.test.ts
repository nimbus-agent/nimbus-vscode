import { describe, expect, test } from "vitest";

import { renderReceived, renderShare, renderVerify } from "../../src/share/render.js";
import { BODY, inboxRow, NOW, record, shareFile } from "./share-fixtures.js";

describe("a share body that is not what it should be", () => {
  test.each([
    ["not JSON", "{"],
    ["not an object", "[1]"],
  ])("%s is said to be unreadable", (_name, bodyJson) => {
    const tab = renderShare(record({ bodyJson }), NOW);
    expect(tab).toContain("The signed body could not be read.");
  });

  test("malformed turns and tool calls are skipped, the rest shown", () => {
    const body = {
      ...BODY,
      turns: [null, { role: "user" }, { text: "kept turn" }],
      toolCalls: [7, {}, { toolId: "x.y" }],
      recipe: { steps: 1 },
    };
    const tab = renderShare(record({ bodyJson: JSON.stringify(body) }), NOW);
    expect(tab).toContain("**turn**");
    expect(tab).toContain("kept turn");
    expect(tab).toContain("**Tool call** x.y · unknown service · unknown");
    expect(tab).toContain("**Recipe**");
  });

  test("a body of very many short turns still opens, cut to what fits", () => {
    const many = 200_000;
    const body = { ...BODY, turns: Array.from({ length: many }, () => ({ text: "x" })) };
    const tab = renderShare(record({ bodyJson: JSON.stringify(body) }), NOW);
    expect(tab).toContain("**turn**");
    const shown = tab.split("**turn**").length - 1;
    const notShown = Number(/(\d+) more not shown\./.exec(tab)?.[1]);
    // Every turn and the one tool call is either shown or counted.
    expect(shown + notShown).toBe(many + BODY.toolCalls.length);
  });

  test("a session-less share that never expires says both", () => {
    const tab = renderShare(record({ sessionId: null, expiresAt: null, redactionSet: [] }), NOW);
    expect(tab).toContain("no session");
    expect(tab).toContain("**Expires:** never");
    expect(tab).toContain("0 strings redacted");
  });
});

describe("a received share's provenance lines", () => {
  test("no claimed key, no body: nothing is invented", () => {
    const row = inboxRow({ share: shareFile({ body: "text" as unknown as never }) });
    const tab = renderReceived(row, NOW);
    expect(tab).toContain("**Origin's claimed key prefix:** (none)");
    expect(tab).not.toContain("does not match");
  });

  test("a signing key unlike the claimed one is flagged, and a long chain is cut", () => {
    const chain = Array.from({ length: 12 }, (_, i) => ({ gatewayLabel: `gw-${i}` }));
    const row = inboxRow({
      share: shareFile({
        sig: { alg: "ed25519", pubkey: "OTHERKEY", signature: "s" },
        forwarding: { hops: 12, chain: chain as never },
      }),
    });
    const tab = renderReceived(row, NOW);
    expect(tab).toContain("The signing key does not match");
    expect(tab).toContain("gw-9, and 2 more");
  });
});

describe("a verification that found problems", () => {
  test("says each, cuts a long error list and notes unsaved edits", () => {
    const tab = renderVerify(
      {
        ok: false,
        signatureValid: false,
        contentHashValid: false,
        expired: true,
        origin: { label: "alice-gw" },
        errors: Array.from({ length: 22 }, (_, i) => `error ${i}`),
      } as never,
      "a.nimbus-share",
      true,
    );
    expect(tab).toContain("**Not valid**");
    expect(tab).toContain("does not match");
    expect(tab).toContain("alice-gw (claimed");
    expect(tab).toContain("- 2 more not shown.");
    expect(tab).toContain("unsaved changes");
  });
});
