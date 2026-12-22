// A logger and symbol provider for the CodeLens adapter.

import { vi } from "vitest";
import { registerFunctionCodeLens } from "../../../src/codelens/real-code-lens.js";
import { languages } from "../vscode-stub.js";

export function logger() {
  const debug = vi.fn();
  return { log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug }, debug };
}

export const DOC = { uri: { fsPath: "/p/a.ts", scheme: "file" } };

export function provider(enabled = true) {
  const { log, debug } = logger();
  registerFunctionCodeLens({ enabled: () => enabled, log });
  const p = languages.lastCodeLensProvider;
  if (p === undefined) throw new Error("no CodeLens provider was registered");
  return { p, debug };
}
