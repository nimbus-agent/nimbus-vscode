import type { PersonView } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { personTitle, renderPerson } from "../../src/people/render.js";

const base: PersonView = {
  id: "p_1",
  displayName: "Dana Cohen",
  canonicalEmail: null,
  githubLogin: null,
  gitlabLogin: null,
  slackHandle: null,
  linearMemberId: null,
  jiraAccountId: null,
  notionUserId: null,
  bitbucketUuid: null,
  microsoftUserId: null,
  discordUserId: null,
  linked: false,
  metadata: {},
  itemCount: 12,
};
const mk = (o: Partial<PersonView>): PersonView => ({ ...base, ...o });

describe("renderPerson", () => {
  it("heads with the display name", () => {
    expect(renderPerson(base).startsWith("# Dana Cohen\n")).toBe(true);
  });

  it("uses the no-name heading for null and e-mail-shaped names", () => {
    expect(renderPerson(mk({ displayName: null }))).toContain("# A person with no name recorded");
    const out = renderPerson(mk({ displayName: "x@y.io" }));
    expect(out).toContain("# A person with no name recorded");
    expect(out).not.toContain("x@y.io");
  });

  it("lists only set handles, in inline code", () => {
    const out = renderPerson(mk({ githubLogin: "dana", slackHandle: "dc" }));
    expect(out).toContain("GitHub");
    expect(out).toContain("`dana`");
    expect(out).toContain("Slack");
    expect(out).not.toContain("GitLab");
    expect(out).not.toContain("No account handle recorded.");
  });

  it("says so when there is no handle", () => {
    expect(renderPerson(mk({ githubLogin: "  " }))).toContain("No account handle recorded.");
  });

  it("treats an e-mail-shaped handle as absent", () => {
    const out = renderPerson(mk({ slackHandle: "dana@acme.com" }));
    expect(out).not.toContain("dana@acme.com");
    expect(out).toContain("No account handle recorded.");
  });

  it("names other services without their ids", () => {
    const out = renderPerson(
      mk({
        jiraAccountId: "JIRA-SECRET-1",
        linearMemberId: "LIN-SECRET-2",
        notionUserId: "NOT-SECRET-3",
        bitbucketUuid: "BB-SECRET-4",
        microsoftUserId: "MS-SECRET-5",
        discordUserId: "DC-SECRET-6",
      }),
    );
    expect(out).toContain("Also known to:");
    for (const s of ["Jira", "Linear", "Notion", "Bitbucket", "Microsoft", "Discord"]) {
      expect(out).toContain(s);
    }
    expect(out).not.toContain("SECRET");
  });

  it("omits the services line when none", () => {
    expect(renderPerson(base)).not.toContain("Also known to:");
  });

  it("has both linked sentences", () => {
    expect(renderPerson(mk({ linked: true }))).toContain(
      "Nimbus has linked this person's accounts across services.",
    );
    expect(renderPerson(base)).toContain(
      "Nimbus knows this person from one service; their other accounts may be separate records.",
    );
  });

  it("states the authored count, unknown when missing", () => {
    expect(renderPerson(base)).toContain("Authored 12 items in the local index.");
    const out = renderPerson({ ...base, itemCount: undefined } as unknown as PersonView);
    expect(out).toContain("unknown");
    expect(out).not.toContain("Authored 0");
  });

  it("shows the person id in inline code and the closing sentence", () => {
    const out = renderPerson(base);
    expect(out).toContain("`p_1`");
    expect(out).toContain(
      "From the local index, as of the last sync. Nimbus does not show e-mail addresses.",
    );
  });

  it("does not show an e-mail-shaped person id", () => {
    const p = mk({ id: "dana@acme.com" });
    const out = renderPerson(p);
    expect(out).toContain("The person id is not shown: it looks like an e-mail address.");
    expect(out).not.toContain("dana@acme.com");
    expect(personTitle(p, "a reviewer")).not.toContain("dana@acme.com");
  });

  it("never reads canonicalEmail or metadata", () => {
    const p = mk({});
    for (const k of ["canonicalEmail", "metadata"]) {
      Object.defineProperty(p, k, {
        get() {
          throw new Error(`read ${k}`);
        },
      });
    }
    expect(() => renderPerson(p)).not.toThrow();
    expect(() => personTitle(p, "x")).not.toThrow();
  });

  it("keeps sentinels in canonicalEmail and metadata out", () => {
    const p = mk({
      canonicalEmail: "SENTINEL-EMAIL@secret.example",
      metadata: { note: "SENTINEL-META" },
    });
    const out = renderPerson(p) + personTitle(p, "x");
    expect(out).not.toContain("SENTINEL");
  });

  it("escapes prose in the name and survives odd shapes", () => {
    expect(renderPerson(mk({ displayName: "A*B\u2028C" }))).toContain("# A\\*B C");
    expect(() => renderPerson({ id: 5, linked: "yes" } as unknown as PersonView)).not.toThrow();
  });
});

describe("personTitle", () => {
  it("uses the name", () => {
    expect(personTitle(base, "a reviewer")).toBe("Person — Dana Cohen.md");
  });
  it("uses the fallback for null, blank or e-mail-shaped names", () => {
    expect(personTitle(mk({ displayName: null }), "a reviewer")).toBe("Person — a reviewer.md");
    expect(personTitle(mk({ displayName: " " }), "a reviewer")).toBe("Person — a reviewer.md");
    expect(personTitle(mk({ displayName: "x@y.io" }), "a reviewer")).toBe("Person — a reviewer.md");
  });
  it("is Person.md when the part is empty", () => {
    expect(personTitle(mk({ displayName: "///" }), "")).toBe("Person.md");
  });
});

describe("adversarial e-mail screening", () => {
  const chars: [string, string][] = [
    ["ZWSP", "\u200b"],
    ["LRM", "\u200e"],
    ["RLO", "\u202e"],
    ["C0", "\u0001"],
    ["soft hyphen", "\u00ad"],
  ];
  const leaks = (p: PersonView, fallback = "a reviewer"): void => {
    expect(renderPerson(p)).not.toContain("acme");
    expect(personTitle(p, fallback)).not.toContain("acme");
  };
  describe.each(chars)("%s inside an address", (_n, ch) => {
    const addr = `dana@${ch}acme.com`;
    it("in displayName", () => leaks(mk({ displayName: addr })));
    it("in a handle", () => {
      leaks(mk({ githubLogin: addr, gitlabLogin: addr, slackHandle: addr }));
    });
    it("in id", () => leaks(mk({ id: addr })));
    it("in the fallback label", () => leaks(mk({ displayName: null }), addr));
  });
  it("a whitespace-padded handle", () => leaks(mk({ slackHandle: "  dana@acme.com\t " })));
  it("a mixed-case handle", () =>
    leaks(mk({ githubLogin: "Dana@ACME.com".replace("ACME", "Acme") })));
  it("mailto:", () =>
    leaks(mk({ displayName: "mailto:dana@acme.com", slackHandle: "mailto:dana@acme.com" })));
  it("angle brackets", () =>
    leaks(mk({ displayName: "<dana@acme.com>", githubLogin: "<dana@acme.com>" })));
  it("a name with an address in angle brackets gives the no-name heading", () => {
    const p = mk({ displayName: "Dana <dana@acme.com>" });
    expect(renderPerson(p)).toContain("# A person with no name recorded");
    leaks(p);
  });
  it("an unsendable, non-address id is hidden without the e-mail sentence", () => {
    const out = renderPerson(mk({ id: "p 1" }));
    expect(out).toContain("The person id is not shown.");
    expect(out).not.toContain("p 1");
    expect(out).not.toContain("e-mail address.\n\nThe person id");
  });
  it("a git: id is hidden", () => {
    expect(renderPerson(mk({ id: "git:x" }))).not.toContain("git:x");
  });
  it("a blank service id is not listed", () => {
    expect(renderPerson(mk({ jiraAccountId: "  ", notionUserId: "n" }))).toMatch(
      /Also known to: Notion\./,
    );
  });
});

describe("whitespace-split addresses", () => {
  it.each([
    ["U+200A", "\u200a"],
    ["U+2009", "\u2009"],
    ["U+202F", "\u202f"],
    ["U+205F", "\u205f"],
    ["U+1680", "\u1680"],
    ["tab", "\t"],
    ["space", " "],
  ])("%s inside an address", (_n, ch) => {
    const addr = `dana@acme${ch}.com`;
    const p = mk({ id: addr, githubLogin: addr, slackHandle: addr, displayName: addr });
    expect(renderPerson(p)).not.toContain("acme");
    expect(personTitle(p, "a reviewer")).not.toContain("acme");
    expect(personTitle(mk({ displayName: null }), addr)).not.toContain("acme");
  });
});
