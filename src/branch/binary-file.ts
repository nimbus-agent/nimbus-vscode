import { open } from "node:fs/promises";

/** How much of a file is searched for a NUL: git's own window for "binary". */
const SNIFF_BYTES = 8000;

/**
 * Whether a file holds a NUL in its first 8,000 bytes. For a file VS Code
 * refused to open as text, which it does for binary files just as for absent
 * ones; a file that cannot be read is not called binary.
 */
export async function looksBinaryFile(absPath: string): Promise<boolean> {
  try {
    const handle = await open(absPath, "r");
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(SNIFF_BYTES), 0, SNIFF_BYTES, 0);
      return buffer.subarray(0, bytesRead).includes(0);
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}
