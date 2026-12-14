import { describe, expect, it, vi } from "vitest";
import { showIacDrift } from "../../src/iac/commands.js";
import type { IacDriftCache, IacDriftRead } from "../../src/iac/drift-cache.js";
import { renderIacDrift } from "../../src/iac/render.js";

function setup(reads: IacDriftRead[], choice?: string) {
  const calls: string[] = [];
  const get = vi.fn(
    async (_o?: { fresh: true }) => reads.shift() ?? { kind: "disconnected" as const },
  );
  const cache: IacDriftCache = { get, clear: () => undefined };
  const deps = {
    cache,
    open: vi.fn(async (_t: string, _c: string) => {
      calls.push("open");
    }),
    error: vi.fn(async (..._a: string[]) => choice),
    recollect: vi.fn(() => {
      calls.push("recollect");
    }),
    now: () => 1_000_000,
  };
  return { deps, get, calls };
}

describe("showIacDrift", () => {
  it("reads fresh, opens the document, then recollects once", async () => {
    const read: IacDriftRead = { kind: "ok", findings: [] };
    const { deps, get, calls } = setup([read]);
    await showIacDrift(deps);
    expect(get).toHaveBeenCalledWith({ fresh: true });
    expect(deps.open).toHaveBeenCalledWith("IaC drift.md", renderIacDrift(read, 1_000_000));
    expect(calls).toEqual(["open", "recollect"]);
  });

  it("opens an unsupported message in the tab", async () => {
    const { deps } = setup([{ kind: "unsupported", message: "This Gateway has no IaC drift." }]);
    await showIacDrift(deps);
    expect(deps.open).toHaveBeenCalledTimes(1);
    expect(deps.open.mock.calls[0]?.[1]).toContain("This Gateway has no IaC drift.");
  });

  it("says not connected and opens nothing", async () => {
    const { deps } = setup([{ kind: "disconnected" }]);
    await showIacDrift(deps);
    expect(deps.error).toHaveBeenCalledWith("Nimbus: not connected to the Gateway.");
    expect(deps.open).not.toHaveBeenCalled();
    expect(deps.recollect).not.toHaveBeenCalled();
  });

  it("offers Retry on failure and reads again when chosen", async () => {
    const { deps, get } = setup(
      [
        { kind: "failed", message: "boom\nline two" },
        { kind: "ok", findings: [] },
      ],
      "Retry",
    );
    deps.error.mockResolvedValueOnce("Retry").mockResolvedValue(undefined);
    await showIacDrift(deps);
    expect(deps.error).toHaveBeenCalledWith("boom line two", "Retry");
    expect(get).toHaveBeenCalledTimes(2);
    expect(deps.open).toHaveBeenCalledTimes(1);
  });

  it("does not retry when dismissed", async () => {
    const { deps, get } = setup([{ kind: "failed", message: "boom" }]);
    await showIacDrift(deps);
    expect(get).toHaveBeenCalledTimes(1);
  });
});
