import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { readRegularFile } from "../../src/scm/read-regular-file.js";

describe("readRegularFile", () => {
  let dir = "";
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "nimbus-rrf-"));
    await writeFile(join(dir, "t.md"), "## Summary\n");
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("reads a regular file", async () => {
    const r = await readRegularFile(join(dir, "t.md"), 1024);
    expect(r instanceof Uint8Array ? new TextDecoder().decode(r) : r).toBe("## Summary\n");
  });

  test("reads at most maxBytes", async () => {
    const r = await readRegularFile(join(dir, "t.md"), 4);
    expect(r instanceof Uint8Array ? r.length : r).toBe(4);
  });

  test("a directory is not a file", async () => {
    expect(await readRegularFile(dir, 1024)).toBe("not-file");
  });

  test("a missing file is undefined", async () => {
    expect(await readRegularFile(join(dir, "nope.md"), 1024)).toBeUndefined();
  });

  // new Uint8Array(-1) throws after the open succeeded, which is the same path
  // a failing stat or read takes: the handle is closed and the caller gets
  // undefined rather than an exception.
  test("a read that fails after the open is undefined", async () => {
    expect(await readRegularFile(join(dir, "t.md"), -1)).toBeUndefined();
  });
});
