import { describe, expect, test, vi } from "vitest";
import { createGatedChatClient } from "../../../src/activation/chat-client.js";

/** What the gate recorded, in order: kind, text and action. */
function recordingGate() {
  const recorded: string[] = [];
  const record = vi.fn((kind: string, prompt: string, meta: { action: string }) => {
    recorded.push(`${kind}: ${prompt} (${meta.action})`);
  });
  return { recorded, gate: { check: vi.fn(), record } as never };
}

/** Methods on the prototype, as on the real client: a detached call loses `this`, and so the name. */
class GatewayClient {
  readonly calls: string[] = [];
  constructor(readonly name: string) {}
  askStream(input: string, opts?: { sessionId?: string }) {
    this.calls.push(`ask ${input} ${opts?.sessionId}`);
    return { from: this.name };
  }
  async cancelStream(streamId: string) {
    this.calls.push(`cancel ${streamId}`);
    return { ok: true };
  }
  async getSessionTranscript(params: { sessionId: string }) {
    this.calls.push(`transcript ${params.sessionId}`);
    return `transcript from ${this.name}`;
  }
}

describe("the Ask panel's client", () => {
  test("every call goes to the client that is live now, so a reconnect is picked up", async () => {
    let live: GatewayClient | undefined;
    const { gate, recorded } = recordingGate();
    const client = createGatedChatClient(() => live as never, gate);
    const useAll = async (tag: string) => {
      const handle = client.askStream(`question ${tag}`, { sessionId: `session ${tag}` });
      await client.cancelStream(`stream ${tag}`);
      return [handle, await client.getSessionTranscript({ sessionId: `session ${tag}` })];
    };
    const callsFor = (tag: string) => [
      `ask question ${tag} session ${tag}`,
      `cancel stream ${tag}`,
      `transcript session ${tag}`,
    ];

    const first = new GatewayClient("first");
    live = first;
    expect(await useAll("1")).toEqual([{ from: "first" }, "transcript from first"]);
    const second = new GatewayClient("second");
    live = second;
    expect(await useAll("2")).toEqual([{ from: "second" }, "transcript from second"]);

    expect(first.calls).toEqual(callsFor("1"));
    expect(second.calls).toEqual(callsFor("2"));
    expect(recorded).toEqual(["ask: question 1 (Ask panel)", "ask: question 2 (Ask panel)"]);
  });

  test("with no Gateway connected, every call says so", async () => {
    const client = createGatedChatClient(() => undefined, recordingGate().gate);
    expect(() => client.askStream("anyone there?")).toThrow("not connected");
    await expect(client.cancelStream("s1")).rejects.toThrow("not connected");
    await expect(client.getSessionTranscript({ sessionId: "x" })).rejects.toThrow("not connected");
  });
});
