// The workspace double: settings, trust, folders, the files the attach picker sees, and their events.
import { vi } from "vitest";
import type { ConfigurationChangeEventLike, WorkspaceApi } from "../../../src/vscode-shim.js";

export interface FakeWorkspaceOptions {
  cfg?: Record<string, unknown>;
  /** False simulates Restricted Mode, where no pre-flight skip is honoured. */
  isTrusted?: boolean;
  workspaceFolders?: readonly { uri: { fsPath: string } }[];
  /** What `workspace.findFiles` resolves to — the attach picker's file half. */
  findFilesResult?: readonly { fsPath: string }[];
  /**
   * Absolute fsPath -> file text, backing `workspace.openTextDocument` — what
   * the attachment cache primes from. A path missing here rejects, matching
   * the "file deleted since indexed" case the cache already tolerates.
   */
  fileContents?: Record<string, string>;
}

export function makeFakeWorkspace(opts: FakeWorkspaceOptions) {
  const configChangeHandlers: Array<(e: ConfigurationChangeEventLike) => void> = [];
  const cfgValues = opts.cfg ?? {};
  const closeDocListeners: Array<(d: { uri: { fsPath: string; scheme: string } }) => void> = [];
  const trustGrantedListeners: Array<() => void> = [];

  const workspace: WorkspaceApi = {
    getConfiguration: () => ({
      get: <T>(key: string, dflt: T): T => {
        if (key in cfgValues) return cfgValues[key] as T;
        return dflt;
      },
    }),
    onDidChangeConfiguration: (handler) => {
      configChangeHandlers.push(handler);
      return { dispose: () => undefined };
    },
    isTrusted: opts.isTrusted ?? true,
    workspaceFolders: opts.workspaceFolders,
    textDocuments: [],
    openTextDocument: (fsPath: string) => {
      const text = opts.fileContents?.[fsPath];
      return text === undefined
        ? Promise.reject(new Error("not implemented in test double"))
        : Promise.resolve({ getText: () => text, uri: { fsPath } });
    },
    findFiles: vi.fn((_include: string, _exclude: string | undefined, _max: number) =>
      Promise.resolve([...(opts.findFilesResult ?? [])]),
    ),
    onDidCloseTextDocument: (listener) => {
      closeDocListeners.push(listener);
      return { dispose: () => undefined };
    },
    onDidGrantWorkspaceTrust: (listener) => {
      trustGrantedListeners.push(listener);
      return { dispose: () => undefined };
    },
  };

  return {
    workspace,
    cfgValues,
    configChangeHandlers,
    /** Fires every onDidCloseTextDocument listener for a document. */
    fireDocumentClosed: (d: { uri: { fsPath: string; scheme: string } }): void => {
      for (const l of closeDocListeners) l(d);
    },
    /** Makes the workspace trusted, then fires every onDidGrantWorkspaceTrust listener. */
    fireTrustGranted: (): void => {
      workspace.isTrusted = true;
      for (const l of trustGrantedListeners) l();
    },
  };
}
