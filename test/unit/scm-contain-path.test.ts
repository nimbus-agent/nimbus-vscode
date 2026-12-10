import { describe, expect, test } from "vitest";

import { containPath } from "../../src/scm/contain-path.js";

// realpath as a lookup table: what each path really resolves to.
const resolver =
  (table: Record<string, string | undefined>) =>
  async (p: string): Promise<string | undefined> =>
    p in table ? table[p] : p;

describe("containPath", () => {
  const root = "/work/repo";

  test("a file inside the repository is ok", async () => {
    expect(await containPath(resolver({}), root, "/work/repo/docs/a.md")).toBe("ok");
  });

  test("a symlink resolving outside the repository is outside", async () => {
    const rp = resolver({ "/work/repo/docs/a.md": "/home/me/.ssh/id_rsa" });
    expect(await containPath(rp, root, "/work/repo/docs/a.md")).toBe("outside");
  });

  test("a symlink resolving to a secret file inside is secret", async () => {
    const rp = resolver({ "/work/repo/docs/a.md": "/work/repo/.env" });
    expect(await containPath(rp, root, "/work/repo/docs/a.md")).toBe("secret");
  });

  test("the root itself is outside", async () => {
    expect(await containPath(resolver({}), root, "/work/repo")).toBe("outside");
  });

  test("an unresolvable path is unresolved", async () => {
    const rp = resolver({ "/work/repo/missing.md": undefined });
    expect(await containPath(rp, root, "/work/repo/missing.md")).toBe("unresolved");
  });
});
