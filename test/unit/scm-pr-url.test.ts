import { describe, expect, test } from "vitest";

import type { ForgeRepo } from "../../src/branch/remote.js";
import { forgeItemUrl, PR_URL_TITLE_MAX, prCompareUrl } from "../../src/scm/pr-url.js";

const gh = (repo: string, host = "github.com"): ForgeRepo => ({ service: "github", repo, host });
const gl = (repo: string): ForgeRepo => ({ service: "gitlab", repo, host: "gitlab.com" });
const bb = (repo: string): ForgeRepo => ({ service: "bitbucket", repo, host: "bitbucket.org" });

describe("prCompareUrl — same repository", () => {
  test("GitHub compare with the title", () => {
    expect(
      prCompareUrl({
        base: { forge: gh("o/r"), branch: "main" },
        head: { forge: gh("o/r"), branch: "feat/x" },
        title: "a & b #1",
      }),
    ).toEqual({
      url: "https://github.com/o/r/compare/main...feat/x?expand=1&title=a+%26+b+%231",
      fork: false,
    });
  });

  test("GitLab new merge request with bracketed keys", () => {
    const r = prCompareUrl({
      base: { forge: gl("g/sub/r"), branch: "main" },
      head: { forge: gl("g/sub/r"), branch: "feat/x" },
      title: "T",
    });
    const u = new URL(r?.url ?? "");
    expect(u.origin + u.pathname).toBe("https://gitlab.com/g/sub/r/-/merge_requests/new");
    expect(u.searchParams.get("merge_request[source_branch]")).toBe("feat/x");
    expect(u.searchParams.get("merge_request[target_branch]")).toBe("main");
    expect(u.searchParams.get("merge_request[title]")).toBe("T");
    expect(r?.fork).toBe(false);
  });

  test("Bitbucket new pull request, no title parameter", () => {
    expect(
      prCompareUrl({
        base: { forge: bb("w/r"), branch: "main" },
        head: { forge: bb("w/r"), branch: "feat/x" },
        title: "T",
      })?.url,
    ).toBe("https://bitbucket.org/w/r/pull-requests/new?source=feat%2Fx&dest=main");
  });

  test("repos differing only in case are the same repository", () => {
    expect(
      prCompareUrl({
        base: { forge: gh("Org/Repo"), branch: "main" },
        head: { forge: gh("org/repo"), branch: "feat/x" },
        title: "T",
      })?.fork,
    ).toBe(false);
  });

  test("the title is clamped in the URL", () => {
    const r = prCompareUrl({
      base: { forge: gh("o/r"), branch: "main" },
      head: { forge: gh("o/r"), branch: "x" },
      title: "y".repeat(300),
    });
    expect(new URL(r?.url ?? "").searchParams.get("title")).toHaveLength(PR_URL_TITLE_MAX);
    expect(PR_URL_TITLE_MAX).toBe(200);
  });
});

describe("prCompareUrl — forks", () => {
  test("GitHub: on the base repository, head as owner:name:branch", () => {
    expect(
      prCompareUrl({
        base: { forge: gh("up/r"), branch: "main" },
        head: { forge: gh("me/r"), branch: "feat/x" },
        title: "T",
      }),
    ).toEqual({
      url: "https://github.com/up/r/compare/main...me:r:feat/x?expand=1&title=T",
      fork: true,
    });
  });

  test("GitLab: on the head (fork) repository", () => {
    const r = prCompareUrl({
      base: { forge: gl("up/r"), branch: "main" },
      head: { forge: gl("me/r"), branch: "feat/x" },
      title: "T",
    });
    const u = new URL(r?.url ?? "");
    expect(u.pathname).toBe("/me/r/-/merge_requests/new");
    expect(u.searchParams.get("merge_request[source_branch]")).toBe("feat/x");
    expect(r?.fork).toBe(true);
  });

  test("Bitbucket: no link, since its cross-repository form could not be confirmed", () => {
    expect(
      prCompareUrl({
        base: { forge: bb("up/r"), branch: "main" },
        head: { forge: bb("me/r"), branch: "feat/x" },
        title: "T",
      }),
    ).toBeUndefined();
  });
});

describe("prCompareUrl — refusals", () => {
  const ok = { forge: gh("o/r"), branch: "main" };
  const cases: Array<[string, Parameters<typeof prCompareUrl>[0]]> = [
    [
      "a host with @",
      { base: { ...ok, forge: gh("o/r", "github.com@evil.com") }, head: ok, title: "T" },
    ],
    [
      "a host with a port",
      { base: { ...ok, forge: gh("o/r", "github.com:8443") }, head: ok, title: "T" },
    ],
    ["a repo segment ..", { base: { ...ok, forge: gh("o/..") }, head: ok, title: "T" }],
    ["a branch walking out", { base: ok, head: { ...ok, branch: "a/../../x" }, title: "T" }],
    ["an empty branch segment", { base: ok, head: { ...ok, branch: "a//b" }, title: "T" }],
    [
      "a GitHub repo of three segments",
      { base: { ...ok, forge: gh("a/b/c") }, head: { ...ok, forge: gh("a/b/c") }, title: "T" },
    ],
    [
      "a GitHub repo with a colon",
      { base: { ...ok, forge: gh("o:x/r") }, head: { ...ok, forge: gh("o:x/r") }, title: "T" },
    ],
    [
      "a Bitbucket repo that is not owner/name",
      { base: { ...ok, forge: bb("a/b/c") }, head: { ...ok, forge: bb("a/b/c") }, title: "T" },
    ],
    [
      "a host that does not parse as a URL",
      {
        base: { ...ok, forge: gh("o/r", "bad host") },
        head: { ...ok, forge: gh("o/r", "bad host") },
        title: "T",
      },
    ],
    // The host passes the character check but the URL parser either rejects it
    // (an out-of-range IPv4 octet) or rewrites it (hex IPv4), so the built link
    // would not point where the remote said.
    [
      "a host the URL parser rejects",
      {
        base: { ...ok, forge: gh("o/r", "1.2.3.256") },
        head: { ...ok, forge: gh("o/r", "1.2.3.256") },
        title: "T",
      },
    ],
    [
      "a host the URL parser rewrites",
      {
        base: { ...ok, forge: gh("o/r", "0x7f.0.0.1") },
        head: { ...ok, forge: gh("o/r", "0x7f.0.0.1") },
        title: "T",
      },
    ],
    ["different hosts", { base: ok, head: { ...ok, forge: gh("o/r", "ghe.corp") }, title: "T" }],
    ["different services", { base: ok, head: { forge: gl("o/r"), branch: "x" }, title: "T" }],
  ];
  for (const [name, input] of cases) {
    test(`refuses ${name}`, () => {
      expect(prCompareUrl(input)).toBeUndefined();
    });
  }
});

describe("forgeItemUrl", () => {
  test("GitHub pull request", () => {
    expect(forgeItemUrl(gh("o/r"), 5)).toBe("https://github.com/o/r/pull/5");
  });
  test("GitLab merge request in a nested group, on a self-hosted host", () => {
    expect(forgeItemUrl({ service: "gitlab", repo: "g/s/r", host: "gitlab.example.com" }, 5)).toBe(
      "https://gitlab.example.com/g/s/r/-/merge_requests/5",
    );
  });
  test("Bitbucket, an unknown service, a bad host, a bad repo or number give nothing", () => {
    expect(forgeItemUrl(bb("o/r"), 5)).toBeUndefined();
    expect(forgeItemUrl({ service: "gitea", repo: "o/r", host: "x.dev" }, 5)).toBeUndefined();
    expect(forgeItemUrl(gh("o/r", "evil.com/x"), 5)).toBeUndefined();
    expect(forgeItemUrl(gh("o/../r"), 5)).toBeUndefined();
    expect(forgeItemUrl(gh("o/r/x"), 5)).toBeUndefined();
    expect(forgeItemUrl(gh("o/r"), 0)).toBeUndefined();
  });
});
