import { join } from "node:path";

import { resolveContained } from "./contain-path.js";

// The repository's pull-request template, which a drafted description follows.
// Read only after a containment check: a committed symlink must not pull in a
// file from outside the repository, or a secret one inside it.

export const PR_TEMPLATE_PATHS: readonly string[] = [
  ".github/pull_request_template.md",
  ".github/PULL_REQUEST_TEMPLATE.md",
  "docs/pull_request_template.md",
  "docs/PULL_REQUEST_TEMPLATE.md",
  "pull_request_template.md",
  "PULL_REQUEST_TEMPLATE.md",
  ".gitlab/merge_request_templates/Default.md",
];

export const PR_TEMPLATE_MAX_CHARS = 8_000;
// Enough for PR_TEMPLATE_MAX_CHARS of any UTF-8 text, so the clamp, not the read
// window, decides what is kept.
const READ_WINDOW_BYTES = 32 * 1024;

export interface TemplateFs {
  realpath(p: string): Promise<string | undefined>;
  /** At most `maxBytes`; "not-file" for a directory or other non-regular file; undefined when absent. */
  readRegularFile(p: string, maxBytes: number): Promise<Uint8Array | "not-file" | undefined>;
}

export interface Template {
  readonly path: string;
  readonly text: string;
  readonly clamped: boolean;
}

function clampAtLine(text: string, max: number): { text: string; clamped: boolean } {
  if (text.length <= max) return { text, clamped: false };
  const head = text.slice(0, max);
  const cut = head.lastIndexOf("\n");
  return { text: cut > 0 ? head.slice(0, cut) : head, clamped: true };
}

export async function findTemplate(fs: TemplateFs, root: string): Promise<Template | undefined> {
  for (const path of PR_TEMPLATE_PATHS) {
    const abs = join(root, path);
    const { where, target } = await resolveContained(fs.realpath, root, abs);
    if (where !== "ok" || target === undefined) continue;
    // The resolved path that was checked, never the link again; and re-resolved
    // after the read, so a link retargeted in between is not trusted.
    const bytes = await fs.readRegularFile(target, READ_WINDOW_BYTES);
    if (bytes === undefined || bytes === "not-file") continue;
    if ((await fs.realpath(abs)) !== target) continue;
    const text = new TextDecoder().decode(bytes);
    if (text.includes("\0")) continue;
    return { path, ...clampAtLine(text, PR_TEMPLATE_MAX_CHARS) };
  }
  return undefined;
}
