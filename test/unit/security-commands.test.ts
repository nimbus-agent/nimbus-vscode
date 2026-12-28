import { SecurityScanError } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";
import { createSecretScan, doneAlreadySettled } from "../../src/security/commands.js";
import { allMessages, make, outcome } from "./helpers/security-commands-harness.js";

describe("doneAlreadySettled", () => {
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));
  test("a resolved done is settled", async () => {
    expect(await doneAlreadySettled(Promise.resolve(1), tick)).toBe(true);
  });
  test("a rejected done is settled, and its rejection is handled", async () => {
    expect(await doneAlreadySettled(Promise.reject(new Error("x")), tick)).toBe(true);
  });
  test("a pending done is not", async () => {
    expect(await doneAlreadySettled(new Promise(() => {}), tick)).toBe(false);
  });
});

describe("scan: before the modal", () => {
  test("disconnected says so, and asks nothing", async () => {
    const t = make({ client: () => undefined });
    await createSecretScan(t.deps).scan();
    expect(t.error).toHaveBeenCalledWith("Nimbus: not connected to the Gateway.");
    expect(t.modal).not.toHaveBeenCalled();
  });

  test("a latched -32601 says so before the modal", async () => {
    const t = make();
    t.securityScan.mockRejectedValueOnce(Object.assign(new Error("nope"), { code: -32601 }));
    const s = createSecretScan(t.deps);
    await s.scan();
    expect(t.error).toHaveBeenCalledWith("This Gateway has no secret scan");
    t.modal.mockClear();
    t.error.mockClear();
    await s.scan();
    expect(t.error).toHaveBeenCalledWith("This Gateway has no secret scan");
    expect(t.modal).not.toHaveBeenCalled();
  });

  test("a connection that went away behind the modal says so, and scans nothing", async () => {
    const t = make();
    let gone = false;
    const deps = { ...t.deps, client: () => (gone ? undefined : t.client) };
    t.modal.mockImplementationOnce(async () => {
      gone = true;
      return "Scan Code Only";
    });
    await createSecretScan(deps).scan();
    expect(t.error).toHaveBeenCalledWith("Nimbus: not connected to the Gateway.");
    expect(t.securityScan).not.toHaveBeenCalled();
  });

  test("a second scan while one runs is refused", async () => {
    const t = make();
    let release: () => void = () => {};
    t.modal.mockImplementationOnce(
      () =>
        new Promise((r) => {
          release = () => r("Scan Code Only");
        }),
    );
    const s = createSecretScan(t.deps);
    const first = s.scan();
    await s.scan();
    expect(t.info).toHaveBeenCalledWith("A scan is already running.");
    release();
    await first;
  });

  test.each([
    ["success", () => Promise.resolve(outcome([]))],
    ["a SecurityScanError", () => Promise.reject(new SecurityScanError("j1", -32000, "bad"))],
    ["a timeout", () => Promise.reject(new Error("IPC request timed out after 600000ms: x"))],
  ])("the lock is released after %s", async (_n, d) => {
    const t = make();
    const s = createSecretScan(t.deps);
    t.setDone(d());
    await s.scan();
    t.setDone(Promise.resolve(outcome([])));
    await s.scan();
    expect(allMessages(t.info)).not.toContain("A scan is already running.");
    expect(t.securityScan).toHaveBeenCalledTimes(2);
  });

  test("the lock is released after a cancel at the modal", async () => {
    const t = make();
    t.modal.mockResolvedValueOnce(undefined);
    const s = createSecretScan(t.deps);
    await s.scan();
    await s.scan();
    expect(t.securityScan).toHaveBeenCalledTimes(1);
    expect(allMessages(t.info)).not.toContain("A scan is already running.");
  });
});

describe("scan: the modal and the scope", () => {
  test("the modal says the spec's text and offers three scopes", async () => {
    const t = make();
    await createSecretScan(t.deps).scan();
    const [m, d, ...items] = t.modal.mock.calls[0] as unknown as [string, string, ...string[]];
    expect(m).toBe("Scan the Nimbus index for secrets?");
    expect(d).toBe(
      "This reads what Nimbus has indexed — synced copies, not your working tree. Until it finishes, the Nimbus Gateway answers nothing else: this window's panels, other editors, the CLI and syncs all wait, and the scan cannot be stopped once started. Scanning code only is the fastest.",
    );
    expect(items).toEqual(["Scan Code Only", "Choose a Source…", "Scan Everything"]);
  });

  test("Scan Code Only sends { service: filesystem }; Scan Everything sends {}", async () => {
    const t = make();
    const s = createSecretScan(t.deps);
    await s.scan();
    t.modal.mockResolvedValueOnce("Scan Everything");
    await s.scan();
    expect(t.securityScan.mock.calls[0]?.[0]).toEqual({ service: "filesystem" });
    expect(t.securityScan.mock.calls[1]?.[0]).toEqual({});
  });

  test("Choose a Source… sends the picked source, each with its item count", async () => {
    const t = make();
    t.modal.mockResolvedValueOnce("Choose a Source…");
    t.pick.mockImplementationOnce(async (items) => items[1]);
    await createSecretScan(t.deps).scan();
    const items = t.pick.mock.calls[0]?.[0] ?? [];
    expect(items.map((i) => i.label)).toContain("github");
    expect(items.find((i) => i.label === "github")?.description).toBe("12 items");
    expect(t.securityScan.mock.calls[0]?.[0]).toEqual({ service: "slack" });
  });

  test("a failed connectorListStatus offers only code and everything", async () => {
    const t = make();
    t.modal.mockResolvedValueOnce("Choose a Source…");
    t.connectorListStatus.mockRejectedValueOnce(new Error("down"));
    t.pick.mockImplementationOnce(async (items) => items[1]);
    await createSecretScan(t.deps).scan();
    const items = t.pick.mock.calls[0]?.[0] ?? [];
    expect(items.map((i) => i.label)).toEqual(["Code (filesystem)", "Everything"]);
    expect(t.securityScan.mock.calls[0]?.[0]).toEqual({});
  });

  test("dismissing the source pick scans nothing", async () => {
    const t = make();
    t.modal.mockResolvedValueOnce("Choose a Source…");
    t.pick.mockResolvedValueOnce(undefined);
    await createSecretScan(t.deps).scan();
    expect(t.securityScan).not.toHaveBeenCalled();
  });

  test("params never carry extended", async () => {
    const t = make();
    await createSecretScan(t.deps).scan();
    expect(t.securityScan.mock.calls[0]?.[0]).not.toHaveProperty("extended");
  });
});
