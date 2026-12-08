import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { looksBinaryFile } from "../../src/branch/binary-file.js";

describe("looksBinaryFile", () => {
  let dir = "";
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "nimbus-binary-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("a NUL in the first 8,000 bytes is binary", async () => {
    const p = join(dir, "blob.dat");
    await writeFile(p, Buffer.from([0x42, 0x49, 0x4e, 0x00, 0x01]));
    expect(await looksBinaryFile(p)).toBe(true);
  });

  test("text is not", async () => {
    const p = join(dir, "a.ts");
    await writeFile(p, "export const x = 1;\n");
    expect(await looksBinaryFile(p)).toBe(false);
  });

  test("a NUL past the first 8,000 bytes is not looked for", async () => {
    const p = join(dir, "late.txt");
    await writeFile(p, Buffer.concat([Buffer.alloc(8000, 0x61), Buffer.from([0x00])]));
    expect(await looksBinaryFile(p)).toBe(false);
  });

  test("a file that cannot be read is not binary", async () => {
    expect(await looksBinaryFile(join(dir, "missing.bin"))).toBe(false);
  });
});
