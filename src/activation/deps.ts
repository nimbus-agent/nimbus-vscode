/**
 * What activation is handed: the VS Code surfaces and the seams a test replaces.
 */
import type { ChildProcess } from "node:child_process";

import type { discoverSocketPath, NimbusClient } from "@nimbus-dev/client";
import type { McpJsonRead } from "../agent-kit-commands.js";
import type { StepPresenter } from "../branch/walk-controller.js";
import type { ChatPanelFactory } from "../chat/chat-panel.js";
import type { ParticipantDeps } from "../chat-participant/participant-types.js";
import type { AutoStarter } from "../connection/auto-start.js";
import type { LmToolsDeps } from "../lm-tools/lm-tools.js";
import type { Logger } from "../logging.js";
import type { StreamWriter } from "../quick-ask-stream.js";
import type { GitApiLike } from "../scm/git-types.js";
import type { CommandsApi, DisposableLike, WindowApi, WorkspaceApi } from "../vscode-shim.js";

export interface ActivateDeps {
  window: WindowApi;
  workspace: WorkspaceApi;
  commands: CommandsApi;
  openClient?: (socketPath: string) => Promise<NimbusClient>;
  discoverSocket?: typeof discoverSocketPath;
  chatPanelFactory?: (deps: { log: Logger }) => ChatPanelFactory;
  registerChatParticipant?: (opts: { deps: ParticipantDeps; log: Logger }) => { dispose(): void };
  registerLmTools?: (opts: { deps: LmToolsDeps }) => DisposableLike;
  autoStarter?: AutoStarter;
  /** How `nimbus start` is launched when no `autoStarter` is injected; defaults to `child_process.spawn`. */
  spawnProcess?: (
    cmd: string,
    args: string[],
    options: { detached: boolean; stdio: "ignore"; windowsHide: boolean },
  ) => ChildProcess;
  openReadonlyJson?: (title: string, content: string, as?: "source") => Promise<void>;
  openSource?: (item: { url?: string }) => Promise<void>;
  saveJson?: (defaultName: string, content: string) => Promise<{ fsPath: string } | undefined>;
  searchDebounceMs?: number;
  git?: () => Promise<GitApiLike | undefined>;
  openUntitled?: (opts: { fileName: string; content: string }) => Promise<void>;
  openDiff?: (opts: {
    title: string;
    left: string;
    right: string;
    fileName: string;
  }) => Promise<void>;
  selectionOffsets?: () => { start: number; end: number } | undefined;
  /** The review walkthrough's editor side; the real one is built from real-branch.ts. */
  stepPresenter?: StepPresenter;
  registerBranchHover?: (
    card: (absPath: string, line0: number) => { text: string[]; actions: string } | undefined,
  ) => DisposableLike;
  /** Draft reply's "Copy and open"; the real one is the system clipboard. */
  writeClipboard?: (text: string) => Promise<void>;
  /**
   * The disk checks behind Ask's shared attach path. The defaults wrap
   * `node:fs/promises` and answer `undefined` / `false` on any error.
   */
  fs?: {
    realpath(p: string): Promise<string | undefined>;
    isDirectory(p: string): Promise<boolean>;
  };
  /** The search picker's preview tab; the real one is createSearchPreview. */
  searchPreview?: SearchPreview;
  /** Folder 0's `.vscode/mcp.json`; the real one is readWorkspaceMcpJson. */
  readMcpJson?: () => Promise<McpJsonRead>;
  /** Agent-kit "Open in Terminal": types `cmd` into a terminal in folder 0, unsent. */
  openTerminalWithCommand?: (cmd: string) => void;
  /** Quick Ask's streaming reply tab; the real one is createStreamDocs. */
  streamDocs?: { writerFor(title: string): StreamWriter };
}

export interface SearchPreview {
  show(text: string): Promise<void>;
  close(): Promise<void>;
}
