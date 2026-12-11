import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { pingSocket } from "../../src/connection/ping-socket.js";

// A real node:net server on a path in a fresh temp dir: a unix socket on
// POSIX, a named pipe on Windows (where the pipe name is derived from the path).
function socketPathIn(dir: string): string {
  const name = join(dir, "nimbus-ping.sock");
  return process.platform === "win32" ? `\\\\.\\pipe\\${name.replaceAll(/[\\/:]/g, "-")}` : name;
}

describe("pingSocket", () => {
  let server: Server | undefined;
  let dir: string | undefined;

  afterEach(async () => {
    if (server !== undefined) {
      const s = server;
      await new Promise<void>((resolve) => s.close(() => resolve()));
      server = undefined;
    }
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  test("an empty path is not alive, without trying to connect", async () => {
    expect(await pingSocket("")).toBe(false);
  });

  test("resolves true when something is listening", async () => {
    dir = mkdtempSync(join(tmpdir(), "nimbus-ping-"));
    const path = socketPathIn(dir);
    server = createServer((c) => c.end());
    const s = server;
    await new Promise<void>((resolve) => s.listen(path, resolve));
    expect(await pingSocket(path)).toBe(true);
  });

  test("resolves false when nothing is listening", async () => {
    dir = mkdtempSync(join(tmpdir(), "nimbus-ping-"));
    expect(await pingSocket(socketPathIn(dir))).toBe(false);
  });
});
