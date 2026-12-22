import net from "node:net";
import { afterEach, describe, expect, test, vi } from "vitest";

import { openEditorClient } from "../../src/connection/open-client.js";
import { createFakeGateway, type FakeGateway } from "../ui/fake-gateway.js";

let gw: FakeGateway | undefined;

afterEach(async () => {
  await gw?.stop();
  gw = undefined;
});

// Speaks the same NDJSON the real client speaks: one JSON object per line.
function call(
  socketPath: string,
  method: string,
  params: unknown,
): Promise<{ result?: unknown; notifications: unknown[] }> {
  return new Promise((resolve, reject) => {
    const notifications: unknown[] = [];
    let result: unknown;
    const sock = net.connect(socketPath, () => {
      sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`);
    });
    const timer = setTimeout(() => reject(new Error("fake gateway did not answer")), 3000);
    let buf = "";
    sock.on("data", (chunk) => {
      buf += chunk.toString();
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const msg = JSON.parse(line) as { id?: number; result?: unknown; method?: string };
        if (msg.id === 1) result = msg.result;
        else notifications.push(msg);
      }
      // A brief is done when the response AND its notification have arrived.
      if (result !== undefined && notifications.length > 0) {
        clearTimeout(timer);
        sock.end();
        resolve({ result, notifications });
      }
    });
    sock.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

describe("fake gateway", () => {
  // The extension declares itself an `editor` as its first frame, and the
  // client refuses the connection unless the answer names a kind. The UI suite
  // stood on this: with the fake answering `{}`, nothing ever connected.
  test("accepts the extension's own editor connection", async () => {
    gw = createFakeGateway();
    await gw.start();
    const client = await openEditorClient(gw.socketPath);
    try {
      expect(gw.requests().map((r) => r.method)).toContain("session.declareKind");
    } finally {
      await client.close();
    }
  });

  // A pipe hands over whatever bytes it has, so a chunk can end inside a
  // character. The two writes are separate events: the second waits for the
  // first to have been read.
  test("reads a request whose multi-byte character is split across two chunks", async () => {
    gw = createFakeGateway();
    await gw.start();
    const name = "déploiement — ✓";
    const line = Buffer.from(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "workflow.listRuns", params: { workflowName: name } })}\n`,
    );
    const cut = line.indexOf(Buffer.from("✓")) + 1;
    const sock = net.connect(gw.socketPath);
    try {
      await new Promise<void>((resolve, reject) => {
        sock.once("error", reject);
        sock.once("data", () => resolve());
        sock.once("connect", () => {
          sock.write(line.subarray(0, cut));
          setTimeout(() => sock.write(line.subarray(cut)), 50);
        });
      });
    } finally {
      sock.destroy();
    }
    expect(gw.requests().map((r) => r.params)).toEqual([{ workflowName: name }]);
  });

  test("names a method it does not model, once, and still answers it", async () => {
    const log = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      gw = createFakeGateway();
      await gw.start();
      const client = await openEditorClient(gw.socketPath);
      try {
        await client.workflowList();
        await client.connectorListStatus().catch(() => undefined);
        await client.connectorListStatus().catch(() => undefined);
      } finally {
        await client.close();
      }
      const lines = log.mock.calls.map(([text]) => String(text));
      expect(lines.filter((l) => l.startsWith("[fake-gateway]"))).toEqual([
        "[fake-gateway] no canned answer for connector.listStatus — replying {}\n",
      ]);
    } finally {
      log.mockRestore();
    }
  });

  test("a brief answers with a sessionId and then a briefReady notification", async () => {
    gw = createFakeGateway();
    await gw.start();
    const { result, notifications } = await call(gw.socketPath, "agents.janitor", {
      resourceRef: "svc/legacy",
    });
    expect(result).toEqual({ sessionId: expect.any(String) });
    const note = notifications[0] as { method: string; params: { findings: { kind: string } } };
    expect(note.method).toBe("janitor.briefReady");
    expect(note.params.findings.kind).toBe("janitor");
  });

  // The agent name, not the brief kind: agents.conflicts emits conflicts.briefReady
  // even though the brief's own `kind` is the singular "conflict".
  test("the notification is named for the agent, not the brief kind", async () => {
    gw = createFakeGateway();
    await gw.start();
    const { notifications } = await call(gw.socketPath, "agents.conflicts", { file: "a.ts" });
    expect((notifications[0] as { method: string }).method).toBe("conflicts.briefReady");
  });

  test("a queued error emits briefError instead", async () => {
    gw = createFakeGateway();
    await gw.start();
    gw.queueError("agents.preflight", "namespace not found");
    const { notifications } = await call(gw.socketPath, "agents.preflight", {
      ref: "r",
      namespace: "n",
    });
    const note = notifications[0] as { method: string; params: { error: string } };
    expect(note.method).toBe("preflight.briefError");
    expect(note.params.error).toBe("namespace not found");
  });

  test("every request is recorded with its params", async () => {
    gw = createFakeGateway();
    await gw.start();
    await call(gw.socketPath, "agents.why", { ref: "src/a.ts", line: 7 });
    expect(gw.requests()).toEqual([{ method: "agents.why", params: { ref: "src/a.ts", line: 7 } }]);
  });

  test("reset clears recorded requests and queued errors", async () => {
    gw = createFakeGateway();
    await gw.start();
    gw.queueError("agents.janitor", "boom");
    await call(gw.socketPath, "agents.why", { ref: "a.ts" });
    gw.reset();
    expect(gw.requests()).toEqual([]);
    const { notifications } = await call(gw.socketPath, "agents.janitor", { resourceRef: "x" });
    expect((notifications[0] as { method: string }).method).toBe("janitor.briefReady");
  });

  test("two gateways never collide on a socket path", () => {
    const a = createFakeGateway();
    const b = createFakeGateway();
    expect(a.socketPath).not.toBe(b.socketPath);
  });
});
