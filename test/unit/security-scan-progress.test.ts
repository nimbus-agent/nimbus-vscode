import { describe, expect, it } from "vitest";
import { run } from "../../src/security/commands/run.js";

// The handle keeps one progress callback for the whole scan, while the editor
// swaps the notification once the job id is known.
describe("secret scan progress", () => {
  it("follows the cancellable notification once it replaces the first one", async () => {
    let onProgress: ((p: { scanned: number; total: number }) => void) | undefined;
    let finish: (outcome: unknown) => void = () => {};
    const done = new Promise((resolve) => {
      finish = resolve;
    });
    const shown: string[] = [];
    const client = {
      securityScan: async (_params: unknown, opts: { onProgress: typeof onProgress }) => {
        onProgress = opts.onProgress;
        return { done, cancel: async () => false };
      },
    };
    const deps = {
      now: () => 0,
      macrotask: async () => {},
      withProgress: <R>(_title: string, body: (report: (m: string) => void) => Promise<R>) =>
        body((m) => shown.push(`first: ${m}`)),
      withCancellableProgress: <R>(
        _title: string,
        body: (token: unknown, report: (m: string) => void) => Promise<R>,
      ) => {
        const result = body({ onCancellationRequested: () => ({ dispose: () => {} }) }, (m) =>
          shown.push(`second: ${m}`),
        );
        onProgress?.({ scanned: 2, total: 3 });
        finish({ findings: [] });
        return result;
      },
      timer: () => ({ elapsed: new Promise<void>(() => {}), dispose: () => {} }),
      folders: () => [],
      realpath: async () => undefined,
      info: async () => undefined,
    };

    await run(deps as never, client as never, { kind: "code" }, false);

    expect(shown).toEqual(["second: 2 of 3 items"]);
  });
});
