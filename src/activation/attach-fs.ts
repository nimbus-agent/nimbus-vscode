/**
 * The disk checks behind Ask's attach path, over `node:fs/promises`.
 */
import { realpath as nodeRealpath, stat as nodeStat } from "node:fs/promises";

import type { ActivateDeps } from "./deps.js";

export const defaultAttachFs: NonNullable<ActivateDeps["fs"]> = {
  realpath: async (p) => {
    try {
      return await nodeRealpath(p);
    } catch {
      return undefined;
    }
  },
  isDirectory: async (p) => {
    try {
      return (await nodeStat(p)).isDirectory();
    } catch {
      return false;
    }
  },
};
