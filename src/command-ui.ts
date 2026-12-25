import type { Logger } from "./logging.js";
import type { QuickPickItemLike } from "./vscode-shim.js";

// The window-and-dialog surface a command flow programs against, so the flow
// stays free of `vscode`. Pure; the real adapter is `activation/command-ui-host.ts`.
export interface CommandUi {
  pick<T extends QuickPickItemLike>(
    items: readonly T[],
    opts: { placeHolder: string },
  ): Thenable<T | undefined>;
  input(opts: {
    prompt: string;
    value: string;
    validateInput(v: string): string | undefined;
  }): Thenable<string | undefined>;
  withProgress<T>(title: string, body: () => Promise<T>): Promise<T>;
  open(title: string, content: string, as?: "source"): Promise<void>;
  info(msg: string, ...items: string[]): Thenable<string | undefined>;
  warn(msg: string, ...items: string[]): Thenable<string | undefined>;
  error(msg: string, ...items: string[]): Thenable<string | undefined>;
  now(): number;
  safeUrl(u: string): string | undefined;
  log: Logger;
}
