import { expect, test } from "vitest";
import { chooseRemote, parseRemote } from "../../src/branch/remote.js";

test.each([
  ["git@github.com:acme/api.git", { service: "github", repo: "acme/api", host: "github.com" }],
  ["https://github.com/acme/api", { service: "github", repo: "acme/api", host: "github.com" }],
  [
    "ssh://git@github.com/acme/api.git",
    { service: "github", repo: "acme/api", host: "github.com" },
  ],
  [
    "https://gitlab.com/grp/sub/proj.git",
    { service: "gitlab", repo: "grp/sub/proj", host: "gitlab.com" },
  ],
  [
    "git@bitbucket.org:ws/repo.git",
    { service: "bitbucket", repo: "ws/repo", host: "bitbucket.org" },
  ],
  [
    "https://user:tok@github.com/acme/api.git",
    { service: "github", repo: "acme/api", host: "github.com" },
  ],
  ["https://GitHub.com/acme/api.git/", { service: "github", repo: "acme/api", host: "github.com" }],
])("parseRemote(%s)", (url, want) => expect(parseRemote(url, {})).toEqual(want));

test("an unknown host is undefined unless forgeHosts maps it", () => {
  expect(parseRemote("git@git.corp.example:team/svc.git", {})).toBeUndefined();
  expect(
    parseRemote("git@git.corp.example:team/svc.git", { "git.corp.example": "gitlab" }),
  ).toEqual({
    service: "gitlab",
    repo: "team/svc",
    host: "git.corp.example",
  });
});
test("a forgeHosts value that is not a known service is ignored", () =>
  expect(parseRemote("git@x.example:a/b.git", { "x.example": "svn" })).toBeUndefined());
test("a local path or garbage is undefined", () => {
  expect(parseRemote("/srv/git/repo.git", {})).toBeUndefined();
  expect(parseRemote("", {})).toBeUndefined();
});
test("prefers the branch's upstream remote over origin", () => {
  const r = [
    { name: "origin", fetchUrl: "a" },
    { name: "upstream", fetchUrl: "b" },
  ];
  expect(chooseRemote(r, "upstream")?.name).toBe("upstream");
});
test("an upstream remote that has no fetch URL falls through to origin", () => {
  const r = [
    { name: "upstream", fetchUrl: undefined },
    { name: "origin", fetchUrl: "a" },
  ];
  expect(chooseRemote(r, "upstream")?.name).toBe("origin");
});
test("falls back to origin, then the first remote with a fetchUrl", () => {
  expect(
    chooseRemote(
      [
        { name: "x", fetchUrl: "1" },
        { name: "origin", fetchUrl: "2" },
      ],
      undefined,
    )?.name,
  ).toBe("origin");
  expect(
    chooseRemote(
      [
        { name: "x", fetchUrl: undefined },
        { name: "y", fetchUrl: "2" },
      ],
      undefined,
    )?.name,
  ).toBe("y");
  expect(chooseRemote([], undefined)).toBeUndefined();
});

test.each([
  ["https://github.com/acme/api.git//", "acme/api"],
  ["https://github.com//acme/api.GIT/", "acme/api"],
  ["https://github.com/acme/api/.git", "acme/api"],
  ["https://github.com/acme/.git.git", "acme/.git"],
  ["https://github.com/.git", undefined],
  ["https://github.com//", undefined],
])("parseRemote trims slashes and one .git suffix: %s", (url, repo) => {
  expect(parseRemote(url, {})?.repo).toBe(repo);
});

test("a very long run of slashes is trimmed in linear time", () => {
  const url = `https://github.com/acme/api${"/".repeat(200_000)}x${"/".repeat(200_000)}`;
  const started = Date.now();
  expect(parseRemote(url, {})?.repo.startsWith("acme/api")).toBe(true);
  expect(Date.now() - started).toBeLessThan(1000);
});
