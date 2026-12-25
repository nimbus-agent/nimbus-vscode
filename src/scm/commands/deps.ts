// What the Source Control commands are given, and the two things each asks of it first.

import type { EgressMeta } from "../../egress/preflight.js";
import type { Logger } from "../../logging.js";
import type { WindowApi } from "../../vscode-shim.js";
import type { GitRepositoryLike } from "../git-types.js";
import { resolveRepository } from "../repo-select.js";

export interface ScmClientLike {
  // The third argument documents the intent — only a wrapper from
  // src/egress/gated-client.ts belongs here — but it does not enforce it: a raw
  // NimbusClient still satisfies this shape, since TypeScript accepts a function
  // with fewer parameters. test/unit/egress-choke-point.test.ts is the guard.
  agentInvoke(
    input: string,
    opts: { stream: boolean; agent?: string },
    meta: EgressMeta,
    /** Shown once the gate clears — never over the preview. See gated-client.ts. */
    progressTitle?: string,
  ): Promise<unknown>;
  /** Optional: present when the connected client can prove an egress window. */
  egressProveWindow?(params: {
    since?: number;
    sign?: boolean;
  }): Promise<{ receipt?: { digest: string; sigB64: string; pubkeyB64: string } }>;
}

export interface ScmCommandDeps {
  git(): Promise<import("../git-types.js").GitApiLike | undefined>;
  client(): ScmClientLike | undefined; // undefined = disconnected
  window: WindowApi;
  agent(): string; // askAgent() setting; "" = omit
  skipSecretFiles(): boolean;
  /** nimbus.scm.egressProofTrailer setting; default false. */
  egressProofTrailer(): boolean;
  // Character offsets of the active selection, or undefined when there is no
  // editor or the selection is empty. Supplied by the EditorHost in extension.ts.
  selectionOffsets(): { start: number; end: number } | undefined;
  openReadonly(title: string, content: string, as?: "source"): Promise<void>;
  openUntitled(opts: { fileName: string; content: string }): Promise<void>;
  // fileName is the redacted basename (e.g. "a.ts"); the opener puts it in both
  // virtual URIs so VS Code infers the language from the extension natively.
  openDiff(opts: { title: string; left: string; right: string; fileName: string }): Promise<void>;
  log: Logger;
}

/** The one send, bound to the deps: undefined once "no reply" has been reported. */
export type ScmSend = (
  client: ScmClientLike,
  prompt: string,
  title: string,
  meta: EgressMeta,
) => Promise<string | undefined>;

// Resolve the git API and pick a repository, reporting each failure mode.
// Returns undefined when the caller should stop.
export function resolveRepo(
  deps: ScmCommandDeps,
  preferFile?: string,
): Promise<GitRepositoryLike | undefined> {
  return resolveRepository(deps, preferFile === undefined ? {} : { file: preferFile });
}

// Connection is checked before any diff is read, so a disconnected Gateway
// costs nothing and reports the real problem.
export function requireClient(deps: ScmCommandDeps): ScmClientLike | undefined {
  const client = deps.client();
  if (client === undefined) {
    void deps.window.showErrorMessage("Nimbus: not connected to Gateway.");
  }
  return client;
}
