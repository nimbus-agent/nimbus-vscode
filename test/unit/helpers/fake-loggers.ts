// Loggers for tests: one that drops everything, one of spies, and one that keeps the lines.
import { vi } from "vitest";
import type { Logger } from "../../../src/logging.js";

export const silentLog: Logger = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
};

export function spyLogger() {
  return { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } satisfies Logger;
}

/** Every level appends its message, unlabelled, to `lines`. */
export function loggerInto(lines: string[]): Logger {
  const keep = (m: string): void => {
    lines.push(m);
  };
  return { error: keep, warn: keep, info: keep, debug: keep };
}
