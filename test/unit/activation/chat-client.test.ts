import { describe, expect, test, vi } from "vitest";
import { createGatedChatClient } from "../../../src/activation/chat-client.js";

describe("the Ask panel's client", () => {
  test("resolves the Gateway client on every call, so a reconnect is picked up", async () => {
    let live: unknown;
    const client = createGatedChatClient(() => live as never, {} as never);
    await expect(client.cancelStream("s1")).rejects.toThrow("not connected");
    await expect(client.getSessionTranscript({ sessionId: "x" })).rejects.toThrow("not connected");

    const cancelStream = vi.fn(async () => ({ ok: true }));
    const getSessionTranscript = vi.fn(async () => "transcript");
    live = { cancelStream, getSessionTranscript };
    await client.cancelStream("s2");
    expect(await client.getSessionTranscript({ sessionId: "y" })).toBe("transcript");
    expect(cancelStream).toHaveBeenCalledWith("s2");
    expect(getSessionTranscript).toHaveBeenCalledWith({ sessionId: "y" });
  });
});
