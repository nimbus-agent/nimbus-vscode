import { beforeEach, describe, expect, test, vi } from "vitest";

const { open } = vi.hoisted(() => ({
  open: vi.fn(async (_opts: unknown) => ({ declaredKind: "editor" })),
}));

vi.mock("@nimbus-dev/client", () => ({ NimbusClient: { open } }));

const { openEditorClient } = await import("../../src/connection/open-client.js");

describe("openEditorClient", () => {
  beforeEach(() => {
    open.mockClear();
  });

  test("declares the connection as an editor", async () => {
    const client = await openEditorClient("/tmp/nimbus.sock");
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ socketPath: "/tmp/nimbus.sock", kind: "editor" }),
    );
    expect(client).toEqual({ declaredKind: "editor" });
  });

  test("waits two minutes for a request, so a slow model reply is not cut off at 30 s", async () => {
    await openEditorClient("/tmp/nimbus.sock");
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ requestTimeoutMs: 120_000 }));
  });
});
