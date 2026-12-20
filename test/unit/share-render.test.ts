import type { ShareVerifyResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  receivedTitle,
  renderReceived,
  renderShare,
  renderVerify,
  shareTitle,
  verifyTitle,
} from "../../src/share/render.js";
import { BODY, inboxRow, NOW, record, shareFile } from "./share-fixtures.js";

const fenceLines = (s: string) => s.split("\n").filter((l) => /^`{3,}/.test(l)).length;

describe("titles", () => {
  it("safe parts, no addresses", () => {
    expect(shareTitle(record())).toBe("Share — transcript 2026-12-20.md");
    expect(receivedTitle(inboxRow())).toBe("Received share — alice-gw.md");
    expect(receivedTitle(inboxRow({ originLabel: "dana@example.com" }))).toBe("Received share.md");
    expect(receivedTitle(inboxRow({ originLabel: "a#b?c/d\\e" }))).not.toMatch(/[#?/\\]/);
    expect(verifyTitle("share.json")).toBe("Share verification — share.json.md");
    expect(verifyTitle("dana@example.com.json")).toBe("Share verification.md");
  });
});

describe("hardening", () => {
  it("an out-of-range creation time does not throw", () => {
    expect(shareTitle(record({ createdAt: 1e20 }))).toBe("Share — transcript.md");
  });

  it("a long forwarding chain is cut", () => {
    const chain = Array.from({ length: 50 }, (_, i) => ({
      gatewayLabel: `gw${i}`,
      pubkey: "k",
      sig: "s",
    }));
    const out = renderReceived(
      inboxRow({ share: shareFile({ forwarding: { hops: 50, chain } }) }),
      NOW,
    );
    expect(out).toContain("gw9");
    expect(out).not.toContain("gw10 ");
    expect(out).toContain("and 40 more");
  });
});

describe("renderShare", () => {
  it("the facts", () => {
    const out = renderShare(record(), NOW);
    expect(out).toContain("`sha256:abc`");
    expect(out).toContain("`sess_1`");
    expect(out).toContain("1 string redacted");
    expect(out).not.toContain("token-abc");
    expect(renderShare(record({ sessionId: null, expiresAt: null }), NOW)).toContain("no session");
    expect(renderShare(record({ expiresAt: null }), NOW)).toContain("never");
  });

  it("turns fenced and redacted; tool calls escaped and redacted", () => {
    const body = {
      ...BODY,
      turns: [{ role: "user", text: "ask dana@example.com about ```x```", timestamp: NOW }],
      toolCalls: [
        { toolId: "a*b", service: "[s]", params: { to: "dana@example.com" }, status: "ok" },
      ],
    };
    const out = renderShare(record({ bodyJson: JSON.stringify(body) }), NOW);
    expect(out).not.toContain("dana@example.com");
    expect(out).toContain("````");
    expect(out).toContain("a\\*b");
    expect(out).toContain("\\[s\\]");
    expect(fenceLines(out) % 2).toBe(0);
  });

  it("a recipe fenced and redacted", () => {
    const body = {
      ...BODY,
      kind: "recipe",
      turns: undefined,
      toolCalls: undefined,
      recipe: { owner: "dana@example.com" },
    };
    const out = renderShare(record({ kind: "recipe", bodyJson: JSON.stringify(body) }), NOW);
    expect(out).toContain("(an address)");
    expect(out).not.toContain("dana@example.com");
  });

  it("a long turn is cut; many turns stop between blocks", () => {
    const long = renderShare(
      record({
        bodyJson: JSON.stringify({
          ...BODY,
          turns: [{ role: "user", text: `${"a".repeat(5_000)}TAIL`, timestamp: NOW }],
        }),
      }),
      NOW,
    );
    expect(long).toContain("(cut)");
    expect(long).not.toContain("TAIL");
    const many = Array.from({ length: 80 }, (_, i) => ({
      role: "user",
      text: `${i} ${"b".repeat(3_900)}`,
      timestamp: NOW,
    }));
    const out = renderShare(record({ bodyJson: JSON.stringify({ ...BODY, turns: many }) }), NOW);
    expect(out.length).toBeLessThanOrEqual(201_000);
    expect(out).toMatch(/\d+ more not shown/);
    expect(fenceLines(out) % 2).toBe(0);
  });

  it("malformed bodies", () => {
    expect(renderShare(record({ bodyJson: "{nope" }), NOW)).toContain(
      "The signed body could not be read.",
    );
    const odd = renderShare(
      record({
        bodyJson: JSON.stringify({
          ...BODY,
          turns: [5, { role: 1 }, { role: "user", text: "ok", timestamp: NOW }],
          toolCalls: "x",
        }),
      }),
      NOW,
    );
    expect(odd).toContain("ok");
  });
});

describe("renderReceived", () => {
  it("unverified first; claimed key prefix; mismatch; chain; replay as text", () => {
    const row = inboxRow({
      share: shareFile({
        sig: { alg: "ed25519", pubkey: "OTHERKEY", signature: "s" },
        forwarding: { hops: 1, chain: [{ gatewayLabel: "bob*gw", pubkey: "B", sig: "x" }] },
      }),
    });
    const out = renderReceived(row, NOW);
    expect(out.indexOf("not verified")).toBeLessThan(out.indexOf("## "));
    expect(out).toContain("claimed key prefix");
    expect(out).toContain("`ALICEKEY01234567`");
    expect(out).toMatch(/does not match/);
    expect(out).toContain("bob\\*gw");
    expect(out).toContain("nimbus verify-share <file> --replay");
    expect(out).toContain("1 string redacted");
  });

  it("an address origin is not shown", () => {
    const out = renderReceived(inboxRow({ originLabel: "dana@example.com" }), NOW);
    expect(out).not.toContain("dana@example.com");
  });
});

function verify(over: Partial<ShareVerifyResult> = {}): ShareVerifyResult {
  return {
    ok: true,
    signatureValid: true,
    contentHashValid: true,
    expired: false,
    errors: [],
    ...over,
  };
}

describe("renderVerify", () => {
  it("valid first; origin trusted only when signed", () => {
    const out = renderVerify(
      verify({ origin: { label: "alice-gw", pubkey: "K" } }),
      "share.json",
      false,
    );
    expect(out.startsWith("**Valid**")).toBe(true);
    expect(out).not.toContain("claimed");
    const bad = renderVerify(
      verify({
        ok: false,
        signatureValid: false,
        origin: { label: "dana@example.com", pubkey: "K" },
      }),
      "share.json",
      false,
    );
    expect(bad.startsWith("**Not valid**")).toBe(true);
    expect(bad).toContain("claimed");
    expect(bad).not.toContain("dana@example.com");
  });

  it("errors escaped, at most 20, redacted; forwarding advisory; dirty", () => {
    const errors = Array.from({ length: 25 }, (_, i) => `e${i} *x* dana@example.com`);
    const out = renderVerify(
      verify({ ok: false, errors, forwarding: { hops: 2, chainValid: false, hopsValid: 1 } }),
      "f.json",
      true,
    );
    expect(out).toContain("e19");
    expect(out).not.toContain("e20 ");
    expect(out).toContain("5 more");
    expect(out).toContain("\\*x\\*");
    expect(out).not.toContain("dana@example.com");
    expect(out).toContain("advisory");
    expect(out).toContain("saved");
  });
});
