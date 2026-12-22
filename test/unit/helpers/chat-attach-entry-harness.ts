// The attach entry points over a fake controller and workspace.

import { vi } from "vitest";
import type { AttachEntryDeps, ControllerLike, IndexHit } from "../../../src/chat/attach-entry.js";
import type { Attachment } from "../../../src/chat/attachments.js";
import type { ExtensionToWebview } from "../../../src/chat/chat-protocol.js";

export type Posted = Extract<ExtensionToWebview, { type: "mentionResults" | "suggestion" }>;

export function fakeController(): ControllerLike & { list: Attachment[] } {
  const list: Attachment[] = [];
  return {
    list,
    attach(a: Attachment): boolean {
      if (a.kind === "file" && list.some((x) => x.kind === "file" && x.path === a.path))
        return false;
      list.push(a);
      return true;
    },
    attachments: () => list,
  };
}

export interface Harness {
  deps: AttachEntryDeps;
  ctl: ReturnType<typeof fakeController>;
  posted: Posted[];
  realpaths: Map<string, string>;
  dirs: Set<string>;
  files: string[];
  clock: { t: number };
  cacheFile: ReturnType<typeof vi.fn>;
  controller: ReturnType<typeof vi.fn>;
  reveal: ReturnType<typeof vi.fn>;
  warn: ReturnType<typeof vi.fn>;
  info: ReturnType<typeof vi.fn>;
  realpath: ReturnType<typeof vi.fn>;
  listFiles: ReturnType<typeof vi.fn>;
  searchRanked: ReturnType<typeof vi.fn>;
  attachIndexItem: ReturnType<typeof vi.fn>;
  logWarn: ReturnType<typeof vi.fn>;
}

export function harness(rootOrNone: string | null = "/w"): Harness {
  const root = rootOrNone ?? undefined;
  const ctl = fakeController();
  const posted: Posted[] = [];
  const realpaths = new Map<string, string>();
  const dirs = new Set<string>();
  const files: string[] = [];
  const clock = { t: 0 };
  const cacheFile = vi.fn(async (_rel: string) => {});
  const controller = vi.fn((): ControllerLike | undefined => ctl);
  const reveal = vi.fn();
  const warn = vi.fn();
  const info = vi.fn();
  // Identity by default; a mapping overrides; a mapping to "" means "cannot resolve".
  const realpath = vi.fn(async (p: string): Promise<string | undefined> => {
    const m = realpaths.get(p);
    if (m === "") return undefined;
    return m ?? p;
  });
  const listFiles = vi.fn(async () => [...files]);
  const searchRanked = vi.fn(
    async (_q: string, _n: number): Promise<readonly IndexHit[] | undefined> => [],
  );
  const attachIndexItem = vi.fn(async () => {});
  const logWarn = vi.fn();
  const deps: AttachEntryDeps = {
    root: () => root,
    realpath,
    isDirectory: async (p) => dirs.has(p),
    listFiles,
    cacheFile,
    controller,
    attachedPaths: () => ctl.list.flatMap((a) => (a.kind === "file" ? [a.path] : [])),
    reveal,
    attachIndexItem,
    searchRanked,
    post: (m) => posted.push(m),
    warn,
    info,
    log: { error: vi.fn(), warn: logWarn, info: vi.fn(), debug: vi.fn() },
    now: () => clock.t,
  };
  return {
    deps,
    ctl,
    posted,
    realpaths,
    dirs,
    files,
    clock,
    cacheFile,
    controller,
    reveal,
    warn,
    info,
    realpath,
    listFiles,
    searchRanked,
    attachIndexItem,
    logWarn,
  };
}
