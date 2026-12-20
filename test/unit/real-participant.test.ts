import { beforeEach, describe, expect, test, vi } from "vitest";

type Handler = (
  request: unknown,
  context: unknown,
  response: unknown,
  token: unknown,
) => Promise<{ metadata: Record<string, string> }>;

const host = vi.hoisted(() => {
  class FakeUri {
    constructor(
      public readonly scheme: string,
      public readonly path: string,
    ) {}
    toString(): string {
      return `${this.scheme}:${this.path}`;
    }
    static file(p: string): FakeUri {
      return new FakeUri("file", p);
    }
    static parse(s: string): FakeUri {
      return new FakeUri("parsed", s);
    }
  }
  class FakeLocation {
    constructor(public readonly uri: FakeUri) {}
  }
  return {
    FakeUri,
    FakeLocation,
    handler: undefined as Handler | undefined,
    participantId: undefined as string | undefined,
    activeEditor: undefined as unknown,
    openTextDocument: vi.fn(),
  };
});

vi.mock("vscode", () => ({
  Uri: host.FakeUri,
  Location: host.FakeLocation,
  window: {
    get activeTextEditor() {
      return host.activeEditor;
    },
  },
  workspace: { openTextDocument: host.openTextDocument },
  chat: {
    createChatParticipant: (id: string, handler: Handler) => {
      host.participantId = id;
      host.handler = handler;
      return { dispose: () => undefined };
    },
  },
}));

const turn = vi.hoisted(() => ({
  run: vi.fn(),
}));
vi.mock("../../src/chat-participant/participant.js", () => ({ runParticipantTurn: turn.run }));

import type {
  ChatResponseSink,
  ParticipantDeps,
  ParticipantRequest,
} from "../../src/chat-participant/participant-types.js";
import { registerNimbusChatParticipant } from "../../src/chat-participant/real-participant.js";
import type { Logger } from "../../src/logging.js";

const deps = {} as unknown as ParticipantDeps;

function logger(): Logger & { warns: string[]; errors: string[] } {
  const warns: string[] = [];
  const errors: string[] = [];
  return {
    warns,
    errors,
    error: (m) => errors.push(m),
    warn: (m) => warns.push(m),
    info: () => undefined,
    debug: () => undefined,
  };
}

function response() {
  return {
    markdown: vi.fn(),
    progress: vi.fn(),
    anchor: vi.fn(),
    button: vi.fn(),
  };
}

const token = {
  isCancellationRequested: false,
  onCancellationRequested: (cb: () => void) => {
    cb();
    return { dispose: () => undefined };
  },
};

function register(log: Logger): Handler {
  registerNimbusChatParticipant({ deps, log });
  if (host.handler === undefined) throw new Error("no handler registered");
  return host.handler;
}

function lastRequest(): ParticipantRequest {
  const call = turn.run.mock.calls.at(-1);
  if (call === undefined) throw new Error("runParticipantTurn was not called");
  return call[0] as ParticipantRequest;
}

describe("registerNimbusChatParticipant", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    host.activeEditor = undefined;
    turn.run.mockResolvedValue({ sessionId: "s-1" });
  });

  test("registers under the nimbus participant id", () => {
    register(logger());
    expect(host.participantId).toBe("nimbus-agent.nimbus");
  });

  test("a free-form turn reads #file references in order and skips an unreadable one", async () => {
    const log = logger();
    const handler = register(log);
    const a = new host.FakeUri("file", "/a");
    const c = new host.FakeLocation(new host.FakeUri("file", "/c"));
    host.openTextDocument.mockImplementation(async (uri: { path: string }) => {
      if (uri.path === "/b") throw new Error("gone");
      return {
        fileName: uri.path,
        languageId: "typescript",
        getText: () => `text of ${uri.path}`,
      };
    });
    const out = await handler(
      {
        prompt: "hi",
        command: undefined,
        references: [
          { value: a },
          { value: new host.FakeUri("file", "/b") },
          { value: "plain string" },
          { value: c },
        ],
      },
      { history: [{ result: { metadata: { nimbusSessionId: "prior" } } }] },
      response(),
      token,
    );
    const req = lastRequest();
    expect(req.prompt).toBe("hi");
    expect(req.priorSessionId).toBe("prior");
    expect(req.command).toBeUndefined();
    expect(req.attachments.map((x) => x.path)).toEqual(["/a", "/c"]);
    expect(req.attachments[0]?.code).toBe("text of /a");
    expect(log.warns.join("\n")).toContain("could not read reference");
    expect(out).toEqual({ metadata: { nimbusSessionId: "s-1" } });
  });

  test("a slash command takes the active selection and ignores #file references", async () => {
    const handler = register(logger());
    const getText = vi.fn((range?: unknown) => (range === undefined ? "whole" : "picked"));
    host.activeEditor = {
      selection: { isEmpty: false },
      document: { fileName: "/f.ts", languageId: "typescript", getText },
    };
    await handler(
      { prompt: "x", command: "incident", references: [{ value: new host.FakeUri("file", "/a") }] },
      { history: [] },
      response(),
      token,
    );
    const req = lastRequest();
    expect(req.command).toBe("incident");
    expect(req.selection).toEqual({ path: "/f.ts", languageId: "typescript", code: "picked" });
    expect(req.attachments).toEqual([]);
    expect(host.openTextDocument).not.toHaveBeenCalled();
  });

  test("a slash command with an empty selection reads the whole document, and with no editor sends none", async () => {
    const handler = register(logger());
    host.activeEditor = {
      selection: { isEmpty: true },
      document: { fileName: "/f.ts", languageId: "typescript", getText: () => "whole" },
    };
    await handler(
      { prompt: "x", command: "blast", references: [] },
      { history: [] },
      response(),
      token,
    );
    expect(lastRequest().selection?.code).toBe("whole");

    host.activeEditor = undefined;
    await handler(
      { prompt: "x", command: "owns", references: [] },
      { history: [] },
      response(),
      token,
    );
    expect(lastRequest().selection).toBeUndefined();
  });

  test("an unknown slash command is treated as a free-form turn", async () => {
    const handler = register(logger());
    await handler(
      { prompt: "x", command: "bogus", references: [] },
      { history: [] },
      response(),
      token,
    );
    expect(lastRequest().command).toBeUndefined();
  });

  test("the sink maps to the response stream, and the token to the cancellation view", async () => {
    const handler = register(logger());
    const res = response();
    let seenCancelled: boolean | undefined;
    const cancelCb = vi.fn();
    turn.run.mockImplementationOnce(
      async (_req: unknown, _deps: unknown, sink: ChatResponseSink, cancel: unknown) => {
        sink.markdown("m");
        sink.progress("p");
        sink.citation({ label: "web", target: "https://example.com/x" });
        sink.citation({ label: "local", target: "/tmp/x" });
        sink.button("go", "cmd.id");
        sink.button("go2", "cmd.id2", [1]);
        const c = cancel as { isCancelled: boolean; onCancelled(cb: () => void): unknown };
        seenCancelled = c.isCancelled;
        c.onCancelled(cancelCb);
        return { sessionId: undefined };
      },
    );
    const out = await handler({ prompt: "x", references: [] }, { history: [] }, res, token);
    expect(seenCancelled).toBe(false);
    expect(cancelCb).toHaveBeenCalledOnce();
    expect(res.markdown).toHaveBeenCalledWith("m");
    expect(res.progress).toHaveBeenCalledWith("p");
    expect(String(res.anchor.mock.calls[0]?.[0])).toBe("parsed:https://example.com/x");
    expect(String(res.anchor.mock.calls[1]?.[0])).toBe("file:/tmp/x");
    expect(res.button).toHaveBeenNthCalledWith(1, {
      title: "go",
      command: "cmd.id",
      arguments: [],
    });
    expect(res.button).toHaveBeenNthCalledWith(2, {
      title: "go2",
      command: "cmd.id2",
      arguments: [1],
    });
    expect(out).toEqual({ metadata: {} });
  });

  test("an unexpected failure is logged and answered, never thrown", async () => {
    const log = logger();
    const handler = register(log);
    const res = response();
    turn.run.mockRejectedValueOnce(new Error("boom"));
    const out = await handler({ prompt: "x", references: [] }, { history: [] }, res, token);
    expect(out).toEqual({ metadata: {} });
    expect(log.errors.join("\n")).toContain("boom");
    expect(res.markdown).toHaveBeenCalledWith(
      "Nimbus ran into an unexpected problem handling that request.",
    );
  });
});

describe("the day-brief slash commands reach the handler", () => {
  test.each(["oncall", "standup", "excellence"])("/%s", async (command) => {
    const handler = register(logger());
    host.activeEditor = undefined;
    await handler({ prompt: "", command, references: [] }, { history: [] }, response(), token);
    expect(lastRequest().command).toBe(command);
  });
});
