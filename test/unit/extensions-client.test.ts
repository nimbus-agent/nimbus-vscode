import { JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { classifyExtensionsError, extensionsErrorToken } from "../../src/extensions/client.js";

const rpc = (message: string, code: number | null, data?: unknown) =>
  new JsonRpcError(message, code, data);

describe("classifyExtensionsError", () => {
  it("demo by data.kind, by data.code, by message", () => {
    expect(classifyExtensionsError(rpc("x", -32000, { kind: "demo_forbidden" }))).toBe("demo");
    expect(classifyExtensionsError(rpc("x", -32000, { code: "ERR_DEMO_FORBIDDEN" }))).toBe("demo");
    expect(classifyExtensionsError(rpc("ERR_DEMO_FORBIDDEN: no", -32000))).toBe("demo");
  });

  it("method not found", () => {
    expect(classifyExtensionsError(rpc("Method not found", -32601))).toBe("unsupported");
  });

  it("a transport timeout, but not a JSON-RPC error saying so", () => {
    expect(
      classifyExtensionsError(new Error("IPC request timed out after 60000ms: registry.search")),
    ).toBe("timeout");
    expect(classifyExtensionsError(rpc("IPC request timed out after 1ms", -32000))).toBe("other");
  });

  it("a registry refusal", () => {
    expect(classifyExtensionsError(rpc("ERR_REGISTRY_NOT_FOUND: no such id", -32000))).toBe(
      "registry",
    );
    expect(classifyExtensionsError(rpc("x", -32000, { code: "ERR_REGISTRY_FETCH" }))).toBe(
      "registry",
    );
  });

  it("a LAN refusal", () => {
    expect(classifyExtensionsError(rpc("registry.* is refused over the LAN", -32000))).toBe("lan");
  });

  it("anything else", () => {
    expect(classifyExtensionsError(new Error("boom"))).toBe("other");
  });
});

describe("extensionsErrorToken", () => {
  it("data.code first, then the message", () => {
    expect(extensionsErrorToken(rpc("ERR_B: m", -32000, { code: "ERR_A" }))).toBe("ERR_A");
    expect(extensionsErrorToken(rpc("ERR_B: m", -32000))).toBe("ERR_B");
  });
});
