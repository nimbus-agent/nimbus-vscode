import type { ShareApprovalRequest } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  EXPIRY_CHOICES,
  fullPreviewMarkdown,
  isOurRequest,
  modalDetail,
  modalTitle,
  previewText,
  previewTitle,
  type SentShare,
  SHARE_TEXT,
  saveFileName,
} from "../../src/share/create-text.js";

function req(over: Partial<ShareApprovalRequest> = {}): ShareApprovalRequest {
  return {
    requestId: "r1",
    sessionId: "s1",
    kind: "transcript",
    preview: { turns: [] },
    redactionSet: [],
    sink: "file",
    destination: "/home/me/a.share.json",
    ...over,
  };
}

const sent: SentShare = { sessionId: "s1", kind: "transcript", path: "/home/me/a.share.json" };

describe("isOurRequest", () => {
  it("matches an exact request", () => {
    expect(isOurRequest(req(), sent, "linux")).toBe(true);
  });

  it("refuses a different session, kind or sink", () => {
    expect(isOurRequest(req({ sessionId: "s2" }), sent, "linux")).toBe(false);
    expect(isOurRequest(req({ kind: "recipe" }), sent, "linux")).toBe(false);
    expect(isOurRequest(req({ sink: "http" }), sent, "linux")).toBe(false);
  });

  it("refuses a different destination", () => {
    expect(isOurRequest(req({ destination: "/a" }), { ...sent, path: "/b" }, "linux")).toBe(false);
  });

  it("ties a null destination to a keep-only share", () => {
    expect(isOurRequest(req({ destination: null }), sent, "linux")).toBe(false);
    const keep: SentShare = { sessionId: "s1", kind: "transcript" };
    expect(isOurRequest(req({ destination: null }), keep, "linux")).toBe(true);
    expect(isOurRequest(req(), keep, "linux")).toBe(false);
  });

  it("compares paths case-insensitively on win32 only", () => {
    const w: SentShare = { ...sent, path: "C:\\X\\a.json" };
    const r = req({ destination: "c:\\x\\A.JSON" });
    expect(isOurRequest(r, w, "win32")).toBe(true);
    expect(isOurRequest(r, w, "linux")).toBe(false);
  });
});

describe("saveFileName", () => {
  it("removes characters a file name cannot hold", () => {
    expect(saveFileName('a:b/c*?"<>|d', "transcript")).toBe("abcd.share.json");
  });

  it("collapses .. and uses yaml for a recipe", () => {
    const n = saveFileName("..\\..\\x", "recipe");
    expect(n).not.toContain("..");
    expect(n.endsWith(".share.yaml")).toBe(true);
  });

  it("never names the file after an address, nor leaves it empty", () => {
    expect(saveFileName("me@x.co", "transcript")).toBe("session.share.json");
    expect(saveFileName("  \u0007 ", "transcript")).toBe("session.share.json");
  });

  it("clamps a long title to 60 characters", () => {
    expect(saveFileName("t".repeat(200), "transcript").length).toBeLessThanOrEqual(60 + 11);
  });
});

describe("previewText", () => {
  it("replaces addresses and strips controls", () => {
    const t = previewText({ a: "write to a@b.co", b: "bell\u0007here" }, 1500);
    expect(t).not.toContain("a@b.co");
    expect(t).toContain("(an address)");
    expect(t).not.toContain("\u0007");
  });

  it("cuts at the limit with an ellipsis", () => {
    const t = previewText({ a: "x".repeat(5000) }, 1500);
    expect(t.length).toBeLessThanOrEqual(1501);
    expect(t.endsWith("…")).toBe(true);
  });

  it("stops walking once the limit is reached", () => {
    let visited = 0;
    const leaves = Array.from({ length: 10_000 }, (_, i) => i);
    const big = {
      turns: new Proxy(leaves, {
        get(target, prop, receiver) {
          if (typeof prop === "string" && /^\d+$/.test(prop)) {
            visited++;
            return `leaf number ${String(target[Number(prop)])}`;
          }
          return Reflect.get(target, prop, receiver);
        },
      }),
    };
    previewText(big, 1500);
    expect(visited).toBeLessThan(2000);
  });
});

describe("modalTitle", () => {
  it("never shows an address as the title", () => {
    expect(modalTitle("transcript", "me@x.co")).toBe('Share this transcript of "a session"?');
    expect(modalTitle("recipe", "")).toBe('Share this recipe of "a session"?');
  });

  it("puts a title on one plain line", () => {
    expect(modalTitle("recipe", "fix *the*\nbuild")).toBe(
      'Share this recipe of "fix *the* build"?',
    );
  });
});

describe("modalDetail", () => {
  it("counts the redaction set and never lists it", () => {
    const d = modalDetail(req({ redactionSet: ["email", "phone", "token"] }), "7 days");
    expect(d).toContain("3 kinds of data redacted");
    expect(d).not.toMatch(/email|phone|token/);
    expect(d).toContain("7 days");
    expect(d).toContain("/home/me/a.share.json");
  });

  it("says when nothing was redacted and when the share stays in Nimbus", () => {
    const d = modalDetail(req({ redactionSet: [], destination: null }), "Never");
    expect(d).toContain("Nothing redacted");
    expect(d).toContain("Kept in Nimbus only");
  });
});

describe("fullPreviewMarkdown", () => {
  it("fences redacted JSON and cuts it", () => {
    const md = fullPreviewMarkdown({ who: "a@b.co", big: "y".repeat(300_000) });
    expect(md).toMatch(/^```+json\n/);
    expect(md).not.toContain("a@b.co");
    expect(md.length).toBeLessThanOrEqual(200_100);
  });
});

describe("previewTitle", () => {
  it("names the tab after the session, never an address", () => {
    expect(previewTitle("fix build")).toBe("Share preview — fix build.md");
    expect(previewTitle("me@x.co")).toBe("Share preview.md");
    expect(previewTitle(" ")).toBe("Share preview.md");
  });
});

describe("EXPIRY_CHOICES and SHARE_TEXT", () => {
  it("offers never and day multiples", () => {
    expect(EXPIRY_CHOICES.map((c) => c.ms)).toEqual([
      undefined,
      86_400_000,
      7 * 86_400_000,
      30 * 86_400_000,
    ]);
  });

  it("carries the exact sentences", () => {
    expect(SHARE_TEXT.busy).toBe("A share is already waiting for your approval.");
    expect(SHARE_TEXT.shared("0123456789abcdef")).toBe("Shared. Content hash `0123456789ab`.");
    expect(SHARE_TEXT.oldGateway).toBe(
      "Sharing from the editor needs Nimbus Gateway 12.13.0 or later.",
    );
  });
});
