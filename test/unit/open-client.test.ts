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
    expect(open).toHaveBeenCalledWith({ socketPath: "/tmp/nimbus.sock", kind: "editor" });
    expect(client).toEqual({ declaredKind: "editor" });
  });
});
