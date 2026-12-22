// Reading the source tree for the structure tests.

import { readdirSync } from "node:fs";
import { join } from "node:path";

export const CALLS = [".agentInvoke(", ".askStream(", ".workflowRunStream("];

export function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(p));
    else if (entry.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

export const SRC = join(__dirname, "..", "..", "..", "src");
