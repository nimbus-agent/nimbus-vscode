import type { OwnershipBrief } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { createKnownPeople, ownershipPeople } from "../../src/people/known-people.js";
import { isSendablePersonId } from "../../src/people/person-id.js";

describe("isSendablePersonId", () => {
  it("refuses unsendable ids", () => {
    expect(isSendablePersonId("")).toBe(false);
    expect(isSendablePersonId("a".repeat(257))).toBe(false);
    expect(isSendablePersonId("a b")).toBe(false);
    expect(isSendablePersonId("a\u202eb")).toBe(false);
    expect(isSendablePersonId("a\u0000b")).toBe(false);
    expect(isSendablePersonId("git:a@b.c")).toBe(false);
  });
  it("accepts a plain id and the length bounds", () => {
    expect(isSendablePersonId("p_123")).toBe(true);
    expect(isSendablePersonId("a".repeat(256))).toBe(true);
    expect(isSendablePersonId("a")).toBe(true);
  });
});

describe("createKnownPeople", () => {
  it("replace drops the source's previous entries", () => {
    const k = createKnownPeople();
    k.replace("reviewer", [{ personId: "p1", name: "Ann" }]);
    k.replace("reviewer", [{ personId: "p2", name: "Bo" }]);
    expect(k.list().map((p) => p.personId)).toEqual(["p2"]);
  });
  it("keeps other sources and empties on an empty replace", () => {
    const k = createKnownPeople();
    k.replace("owner", [{ personId: "o1", name: "Own" }]);
    k.replace("reviewer", [{ personId: "p1", name: "Ann" }]);
    k.replace("reviewer", [{ personId: "p3", name: "Cy" }]);
    expect(k.list().map((p) => p.personId)).toEqual(["p3", "o1"]);
    k.replace("reviewer", []);
    expect(k.list().map((p) => p.personId)).toEqual(["o1"]);
  });
  it("orders reviewer, owner, you and dedupes keeping the reviewer", () => {
    const k = createKnownPeople();
    k.replace("you", [{ personId: "y", name: null }]);
    k.replace("owner", [{ personId: "x", name: "Owner Name" }]);
    k.replace("reviewer", [{ personId: "x", name: "Rev Name" }]);
    expect(k.list()).toEqual([
      { personId: "x", label: "Rev Name", from: "reviewer" },
      { personId: "y", label: "you", from: "you" },
    ]);
  });
  it("caps at 50", () => {
    const k = createKnownPeople();
    k.replace(
      "reviewer",
      Array.from({ length: 60 }, (_, i) => ({ personId: `p${i}`, name: `N${i}` })),
    );
    expect(k.list()).toHaveLength(50);
  });
  it("never shows an e-mail; uses fallbacks", () => {
    const k = createKnownPeople();
    k.replace("reviewer", [{ personId: "r", name: "dana@acme.com" }]);
    k.replace("owner", [{ personId: "o", name: null }]);
    k.replace("you", [{ personId: "y", name: null }]);
    expect(k.list().map((p) => p.label)).toEqual(["a reviewer", "an owner", "you"]);
  });
  it("falls back when a name is only invisible characters", () => {
    const k = createKnownPeople();
    k.replace("owner", [{ personId: "o1", name: "\u200B" }]);
    k.replace("reviewer", [{ personId: "r1", name: "\u200B\u2060" }]);
    expect(k.list().map((p) => p.label)).toEqual(["a reviewer", "an owner"]);
  });
  it("drops unsendable ids and clamps labels", () => {
    const k = createKnownPeople();
    k.replace("reviewer", [
      { personId: null, name: "N" },
      { personId: "git:a@b.c", name: "G" },
      { personId: "ok", name: `x\n${"y".repeat(200)}` },
    ]);
    const list = k.list();
    expect(list).toHaveLength(1);
    expect(list[0]?.label.length).toBeLessThanOrEqual(81);
    expect(list[0]?.label).not.toContain("\n");
  });
  it("clear empties", () => {
    const k = createKnownPeople();
    k.replace("you", [{ personId: "y", name: null }]);
    k.clear();
    expect(k.list()).toEqual([]);
  });
});

function owner(externalId: string, resolved: boolean, label = "L") {
  return { externalId, label, share: 0.5, resolved };
}
function view(owners: ReturnType<typeof owner>[]) {
  return {
    kind: "directory",
    displayPath: "d",
    owners,
    ownerCount: null,
    ownersAboveFloor: null,
    truncated: null,
  };
}

describe("ownershipPeople", () => {
  it("keeps resolved sendable owners of target and parentDirectory", () => {
    const b = {
      target: view([
        owner("t1", true, "Tee"),
        owner("t2", false),
        owner("git:a@b.c", true),
        owner("", true),
      ]),
      parentDirectory: view([owner("d1", true, "Dee")]),
      get service(): never {
        throw new Error("read service");
      },
      get codeowners(): never {
        throw new Error("read codeowners");
      },
    } as unknown as OwnershipBrief;
    expect(ownershipPeople(b)).toEqual([
      { personId: "t1", name: "Tee" },
      { personId: "d1", name: "Dee" },
    ]);
  });
  it("tolerates null views and odd shapes", () => {
    const b = { target: null, parentDirectory: { owners: "no" } } as unknown as OwnershipBrief;
    expect(ownershipPeople(b)).toEqual([]);
  });
});
