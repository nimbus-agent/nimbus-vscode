import { JsonRpcError, type NimbusClient } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { classifyShareError, type ShareClientLike } from "../../src/share/client.js";

// Compile-time: the real client fits the seam.
const _fits = (c: NimbusClient): ShareClientLike => c;
void _fits;

describe("classifyShareError", () => {
  it("demo by kind, code or message; method not found; other", () => {
    expect(classifyShareError(new JsonRpcError("x", -32000, { kind: "demo_forbidden" }))).toBe(
      "demo",
    );
    expect(classifyShareError(new JsonRpcError("x", -32000, { code: "ERR_DEMO_FORBIDDEN" }))).toBe(
      "demo",
    );
    expect(classifyShareError(new JsonRpcError("ERR_DEMO_FORBIDDEN: no", -32000, undefined))).toBe(
      "demo",
    );
    expect(classifyShareError(new JsonRpcError("Method not found", -32601, undefined))).toBe(
      "unsupported",
    );
    expect(classifyShareError(new Error("boom"))).toBe("other");
  });
});
