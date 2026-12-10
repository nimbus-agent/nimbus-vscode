import { constants } from "node:fs";
import { open } from "node:fs/promises";

// A FIFO opened for reading blocks until a writer appears; non-blocking open
// returns at once, and the isFile check then refuses it. Absent on Windows.
// O_NOFOLLOW refuses a final-component symlink planted after the caller
// resolved and checked the path, where the platform has it.
const FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);

/**
 * At most `maxBytes` of a regular file; "not-file" for a directory, FIFO or
 * device (checked on the open handle, so the file read is the file checked);
 * undefined when it cannot be opened.
 */
export async function readRegularFile(
  path: string,
  maxBytes: number,
): Promise<Uint8Array | "not-file" | undefined> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, FLAGS);
  } catch {
    return undefined;
  }
  try {
    if (!(await handle.stat()).isFile()) return "not-file";
    const buf = new Uint8Array(maxBytes);
    const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead);
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}
