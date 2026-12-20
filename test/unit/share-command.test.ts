import { describe, expect, it } from "vitest";
import {
  isQuotableSessionId,
  outSlug,
  shareCommand,
  validatePeerId,
} from "../../src/share/command.js";

describe("shareCommand", () => {
  it("a transcript to a file, a week", () => {
    expect(
      shareCommand({
        sessionId: "sess_1",
        kind: "transcript",
        where: { type: "file" },
        expires: "7d",
      }),
    ).toBe("nimbus share create sess_1 --out ./nimbus-share-sess_1.json --expires 7d");
  });

  it("a recipe goes to YAML", () => {
    expect(
      shareCommand({
        sessionId: "sess_1",
        kind: "recipe",
        where: { type: "file" },
        expires: undefined,
      }),
    ).toBe("nimbus share create sess_1 --as-recipe --out ./nimbus-share-sess_1.yaml");
  });

  it("http and peer", () => {
    expect(
      shareCommand({ sessionId: "s", kind: "transcript", where: { type: "http" }, expires: "1d" }),
    ).toBe("nimbus share create s --http --expires 1d");
    expect(
      shareCommand({
        sessionId: "s",
        kind: "transcript",
        where: { type: "peer", peerId: "peer_x" },
        expires: "30d",
      }),
    ).toBe("nimbus share create s --to-peer peer_x --expires 30d");
  });

  it("an id it cannot quote gives nothing", () => {
    expect(
      shareCommand({
        sessionId: "-x",
        kind: "transcript",
        where: { type: "http" },
        expires: undefined,
      }),
    ).toBeUndefined();
    expect(
      shareCommand({
        sessionId: "s",
        kind: "transcript",
        where: { type: "peer", peerId: "a b" },
        expires: undefined,
      }),
    ).toBeUndefined();
  });

  it("the slug has no colon", () => {
    expect(outSlug("sess:ab:cd")).toBe("sess-ab-");
    expect(outSlug("::")).toBe("share");
    expect(
      shareCommand({
        sessionId: "sess:ab:cd",
        kind: "transcript",
        where: { type: "file" },
        expires: undefined,
      }),
    ).toBe("nimbus share create sess:ab:cd --out ./nimbus-share-sess-ab-.json");
  });
});

describe("isQuotableSessionId and validatePeerId", () => {
  it("strict allowlists", () => {
    expect(isQuotableSessionId("sess_1:a.b-c")).toBe(true);
    for (const bad of ["-x", "a b", "a;b", "", "a".repeat(129), "a$b"])
      expect(isQuotableSessionId(bad)).toBe(false);
    expect(validatePeerId("peer_x")).toBeUndefined();
    for (const bad of ["", "-p", "a:b", "a b"]) expect(validatePeerId(bad)).toBeDefined();
  });
});
