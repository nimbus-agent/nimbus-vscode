import { describe, expect, it } from "vitest";

import { createUnsupportedLatch, isMethodNotFound, rpcErrorToken } from "../../src/rpc-errors.js";

describe("rpcErrorToken", () => {
  it("reads a string code starting ERR_", () => {
    expect(rpcErrorToken({ code: "ERR_ITEMS_REVIEWS_FORBIDDEN_CLIENT" })).toBe(
      "ERR_ITEMS_REVIEWS_FORBIDDEN_CLIENT",
    );
  });
  it("reads a leading token from the message", () => {
    expect(rpcErrorToken(new Error("ERR_IAC_DRIFT_UNAVAILABLE: no runner"))).toBe(
      "ERR_IAC_DRIFT_UNAVAILABLE",
    );
  });
  it("ignores a token that is not leading", () => {
    expect(rpcErrorToken(new Error("boom ERR_X"))).toBeUndefined();
  });
});

describe("isMethodNotFound", () => {
  it("is true for -32601 only", () => {
    expect(isMethodNotFound({ code: -32601 })).toBe(true);
    expect(isMethodNotFound({ code: -32602 })).toBe(false);
    expect(isMethodNotFound(new Error("x"))).toBe(false);
  });
});

describe("createUnsupportedLatch", () => {
  it("returns what was set, deletes one, clears all", () => {
    const l = createUnsupportedLatch();
    l.set("a", "no a");
    l.set("b", "no b");
    expect(l.get("a")).toBe("no a");
    l.delete("a");
    expect(l.get("a")).toBeUndefined();
    expect(l.get("b")).toBe("no b");
    l.clear();
    expect(l.get("b")).toBeUndefined();
  });
});

import { rpcDataToken } from "../../src/rpc-errors.js";

describe("rpcDataToken", () => {
  it("reads data.code first, only an ERR_ token", () => {
    expect(rpcDataToken({ code: -32001, message: "x", data: { code: "ERR_X" } })).toBe("ERR_X");
    expect(rpcDataToken({ code: -32001, message: "ERR_Y: m", data: { code: "nope" } })).toBe(
      "ERR_Y",
    );
    expect(rpcDataToken(new Error("ERR_Z: m"))).toBe("ERR_Z");
    expect(rpcDataToken(new Error("plain"))).toBeUndefined();
  });
});
