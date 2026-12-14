// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import type { ExtensionToWebview, WebviewToExtension } from "../../src/chat/chat-protocol.js";

const CHAT_SHELL = `
<main id="root">
  <section id="empty-mount"></section>
  <section id="transcript"></section>
  <section id="hitl-mount"></section>
  <footer id="footer">
    <ul id="subtask-list"></ul>
    <span id="status"></span>
    <div id="attach-row">
      <div id="suggest-mount"></div><div id="attach-mount"></div>
      <button type="button" id="attach-btn">Attach…</button>
    </div>
    <div id="mention-mount"></div>
    <form id="input-form">
      <textarea id="input-text"></textarea>
      <button type="submit" id="input-send">Send</button>
      <button type="button" id="input-stop" disabled>Stop</button>
    </form>
  </footer>
</main>
`;

const posted: WebviewToExtension[] = [];

// Mirror a trusted host→webview message (parent frame + vscode-webview origin).
function dispatch(data: ExtensionToWebview): void {
  const ev = new MessageEvent("message", { origin: "vscode-webview://app", data });
  Object.defineProperty(ev, "source", { value: window.parent, configurable: true });
  globalThis.dispatchEvent(ev);
}

function $(sel: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(sel);
  if (el === null) throw new Error(`missing selector: ${sel}`);
  return el;
}

function btn(sel: string): HTMLButtonElement {
  return $(sel) as HTMLButtonElement;
}

function click(el: Element): void {
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

beforeAll(async () => {
  document.body.innerHTML = CHAT_SHELL;
  (
    globalThis as unknown as {
      acquireVsCodeApi: () => {
        postMessage: (m: WebviewToExtension) => void;
        getState: () => unknown;
        setState: (s: unknown) => void;
      };
    }
  ).acquireVsCodeApi = () => ({
    postMessage: (m) => {
      posted.push(m);
    },
    getState: () => undefined,
    setState: () => undefined,
  });
  await import("../../src/chat/webview/main.js");
});

beforeEach(() => {
  posted.length = 0;
  // reset restores a clean, non-streaming shell between tests.
  dispatch({ type: "reset" });
});

describe("webview applyMessage", () => {
  test("reset clears the transcript and shows the empty state", () => {
    dispatch({ type: "userMessage", text: "scratch" });
    dispatch({ type: "reset" });
    expect($("#transcript").innerHTML).toBe("");
    expect($("#empty-mount").innerHTML).toContain("Nothing yet");
  });

  test("hydrate renders stored transcript turns", () => {
    dispatch({ type: "hydrate", turns: [{ role: "user", text: "remembered", timestamp: 1 }] });
    expect($("#transcript").innerHTML).toContain("remembered");
  });

  test("hydrating a session with no turns says so, not 'Nothing yet'", () => {
    dispatch({ type: "reset" });
    dispatch({ type: "hydrate", turns: [] });
    expect($("#empty-mount").innerHTML).toContain("No messages to show");
    expect($("#empty-mount").innerHTML).not.toContain("Nothing yet");
    dispatch({ type: "userMessage", text: "carry on" });
    expect($("#empty-mount").innerHTML).toBe("");
  });

  test("hydrating turns shows no empty state", () => {
    dispatch({ type: "hydrate", turns: [{ role: "user", text: "x", timestamp: 1 }] });
    expect($("#empty-mount").innerHTML).toBe("");
  });

  test("userMessage appends a turn and enters streaming mode", () => {
    dispatch({ type: "userMessage", text: "ask me" });
    expect($("#transcript").innerHTML).toContain("ask me");
    expect(btn("#input-send").disabled).toBe(true);
    expect(btn("#input-stop").disabled).toBe(false);
  });

  test("token updates the streaming turn body", () => {
    dispatch({ type: "userMessage", text: "q" });
    dispatch({ type: "token", text: "partial answer" });
    expect($("#transcript").innerHTML).toContain("partial answer");
  });

  test("subTask inserts then updates a row in place", () => {
    dispatch({ type: "subTask", subTaskId: "t1", status: "running" });
    expect(document.querySelectorAll("li.subtask-row")).toHaveLength(1);
    dispatch({ type: "subTask", subTaskId: "t1", status: "finished", progress: 1 });
    expect(document.querySelectorAll("li.subtask-row")).toHaveLength(1);
    expect($("#subtask-list").innerHTML).toContain("finished");
  });

  test("hitlInline renders a consent card with action buttons", () => {
    dispatch({ type: "hitlInline", requestId: "r1", prompt: "Allow write?", details: { a: 1 } });
    expect($("#hitl-mount").innerHTML).toContain("Allow write?");
    expect(document.querySelector('button.hitl-btn[data-decision="approve"]')).not.toBeNull();
  });

  test("done finalizes streaming and re-enables send", () => {
    dispatch({ type: "userMessage", text: "q" });
    dispatch({ type: "token", text: "a" });
    dispatch({ type: "done", reply: "a", sessionId: "s" });
    expect(btn("#input-send").disabled).toBe(false);
    expect(btn("#input-stop").disabled).toBe(true);
  });

  test("error renders an alert turn", () => {
    dispatch({ type: "error", message: "kaboom" });
    expect($("#transcript").innerHTML).toContain("Error: kaboom");
  });

  test("emptyState renders the disconnected view including the socket path", () => {
    dispatch({ type: "emptyState", sub: "disconnected", socketPath: "/run/n.sock" });
    expect($("#empty-mount").innerHTML).toContain("Gateway not connected");
    expect($("#empty-mount").innerHTML).toContain("/run/n.sock");
  });

  test("themeChange is a no-op", () => {
    expect(() => dispatch({ type: "themeChange" })).not.toThrow();
  });

  test("attachments replaces the composer chip container on every post", () => {
    dispatch({
      type: "attachments",
      chips: [{ id: "a1", label: "src/a.ts", detail: "", state: "sent", chars: 20 }],
      totalChars: 20,
      provisional: true,
    });
    expect($("#attach-mount").innerHTML).toContain("src/a.ts");
    expect($("#attach-mount").innerHTML).toContain("estimated");
    // A later post fully replaces the previous render — no leftover chip.
    dispatch({ type: "attachments", chips: [], totalChars: 0, provisional: true });
    expect($("#attach-mount").innerHTML).toBe("");
  });

  test("turnAttachments is spliced into the user turn userMessage creates next, as a non-removable record", () => {
    dispatch({
      type: "turnAttachments",
      chips: [{ label: "src/a.ts", detail: "", state: "sent", chars: 20 }],
    });
    dispatch({ type: "userMessage", text: "explain this" });
    const turn = document.querySelector("article.turn-user");
    expect(turn?.innerHTML).toContain("src/a.ts");
    expect(turn?.querySelector(".turn-chips")).not.toBeNull();
  });

  test("turnAttachmentsFailed discards the pending manifest before it is ever rendered", () => {
    dispatch({
      type: "turnAttachments",
      chips: [{ label: "src/a.ts", detail: "", state: "sent", chars: 20 }],
    });
    dispatch({ type: "turnAttachmentsFailed" });
    dispatch({ type: "userMessage", text: "explain this" });
    const turn = document.querySelector("article.turn-user");
    expect(turn?.innerHTML).not.toContain("src/a.ts");
    expect(turn?.querySelector(".turn-chips")).toBeNull();
  });

  test("cancelled finalizes the streaming turn, marks it Stopped, and re-enables send", () => {
    dispatch({ type: "userMessage", text: "q" });
    dispatch({ type: "token", text: "partial" });
    dispatch({ type: "cancelled" });
    expect($("#transcript").innerHTML).toContain("partial");
    expect($("#transcript").innerHTML).toContain("Stopped");
    expect($("#transcript").querySelector('[data-streaming="1"]')).toBeNull();
    expect(btn("#input-send").disabled).toBe(false);
    expect(btn("#input-stop").disabled).toBe(true);
  });

  test("cancelled while not streaming is a no-op", () => {
    // beforeEach dispatched reset → not streaming.
    expect(() => dispatch({ type: "cancelled" })).not.toThrow();
    expect(btn("#input-send").disabled).toBe(false);
  });

  test("a cancel that lands after a mid-stream rehydrate marks nothing Stopped", () => {
    // hydrate replaces the transcript without ending the stream, so the
    // streaming bubble a "Stopped" marker would go on no longer exists.
    dispatch({ type: "userMessage", text: "q" });
    dispatch({
      type: "hydrate",
      turns: [{ role: "assistant", text: "an earlier answer", timestamp: 1 }],
    });
    dispatch({ type: "cancelled" });
    expect($("#transcript").innerHTML).toContain("an earlier answer");
    expect($("#transcript").innerHTML).not.toContain("Stopped");
    expect(btn("#input-send").disabled).toBe(false);
    expect(btn("#input-stop").disabled).toBe(true);
  });

  test("a token with no streaming bubble to land in renders nothing", () => {
    dispatch({ type: "token", text: "orphaned" });
    expect($("#transcript").innerHTML).toBe("");
  });
});

describe("webview interactions", () => {
  test("submitting the form posts submitAsk and clears the input", () => {
    const input = $("#input-text") as HTMLTextAreaElement;
    input.value = "hello world";
    $("#input-form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(posted.at(-1)).toEqual({ type: "submitAsk", text: "hello world" });
    expect(input.value).toBe("");
  });

  test("submitting blank input posts nothing", () => {
    const input = $("#input-text") as HTMLTextAreaElement;
    input.value = "   ";
    $("#input-form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(posted).toHaveLength(0);
  });

  test("submitting while streaming is suppressed", () => {
    dispatch({ type: "userMessage", text: "q" });
    posted.length = 0;
    const input = $("#input-text") as HTMLTextAreaElement;
    input.value = "blocked";
    $("#input-form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(posted).toHaveLength(0);
  });

  test("Ctrl+Enter in the textarea submits", () => {
    const input = $("#input-text") as HTMLTextAreaElement;
    input.value = "via keyboard";
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(posted.at(-1)).toEqual({ type: "submitAsk", text: "via keyboard" });
  });

  test("Stop posts stopStream while streaming", () => {
    dispatch({ type: "userMessage", text: "q" });
    posted.length = 0;
    click($("#input-stop"));
    expect(posted.at(-1)).toEqual({ type: "stopStream" });
  });

  test("approving a HITL card posts the decision and swaps the card for a stub", () => {
    dispatch({ type: "hitlInline", requestId: "r9", prompt: "Allow?" });
    const approve = document.querySelector<HTMLButtonElement>(
      'button.hitl-btn[data-decision="approve"]',
    );
    if (approve === null) throw new Error("no approve button");
    click(approve);
    expect(posted.at(-1)).toEqual({ type: "hitlResponse", requestId: "r9", decision: "approve" });
    expect($("#hitl-mount").innerHTML).toContain("Decision recorded: approved");
  });

  test("clicking Stop shows Stopping… and disables the Stop button", () => {
    dispatch({ type: "userMessage", text: "q" });
    click($("#input-stop"));
    expect($("#status").textContent).toBe("Stopping…");
    expect(btn("#input-stop").disabled).toBe(true);
  });

  test("clicking Attach posts openAttachPicker", () => {
    click($("#attach-btn"));
    expect(posted.at(-1)).toEqual({ type: "openAttachPicker" });
  });

  test("clicking a composer chip's remove button posts detachContext with its id", () => {
    dispatch({
      type: "attachments",
      chips: [{ id: "a3", label: "src/a.ts", detail: "", state: "sent", chars: 20 }],
      totalChars: 20,
      provisional: true,
    });
    const removeBtn = document.querySelector<HTMLButtonElement>("#attach-mount button.chip-remove");
    if (removeBtn === null) throw new Error("no chip-remove button");
    click(removeBtn);
    expect(posted.at(-1)).toEqual({ type: "detachContext", id: "a3" });
  });

  test("a sent-turn chip carries the turn-chips class styles.css hides its remove control under", () => {
    dispatch({
      type: "turnAttachments",
      chips: [{ label: "src/a.ts", detail: "", state: "sent", chars: 20 }],
    });
    dispatch({ type: "userMessage", text: "q" });
    const removeBtn = document.querySelector<HTMLButtonElement>(
      "article.turn-user .turn-chips button.chip-remove",
    );
    if (removeBtn === null) throw new Error("no chip-remove button");
    expect(removeBtn.closest(".turn-chips")).not.toBeNull();
  });

  test("empty-state action buttons post their commands", () => {
    dispatch({ type: "emptyState", sub: "disconnected", socketPath: "" });
    const startBtn = document.querySelector<HTMLButtonElement>(
      'button[data-action="startGateway"]',
    );
    if (startBtn === null) throw new Error("no startGateway button");
    click(startBtn);
    expect(posted.at(-1)).toEqual({ type: "startGateway" });

    dispatch({ type: "emptyState", sub: "permission-denied" });
    const logsBtn = document.querySelector<HTMLButtonElement>('button[data-action="openLogs"]');
    if (logsBtn === null) throw new Error("no openLogs button");
    click(logsBtn);
    expect(posted.at(-1)).toEqual({ type: "openLogs" });
  });

  test("Enter alone, or a modifier with another key, does not submit", () => {
    const input = $("#input-text") as HTMLTextAreaElement;
    input.value = "not yet";
    for (const init of [
      { key: "Enter" },
      { key: "a", ctrlKey: true },
      { key: "a", metaKey: true },
    ]) {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }),
      );
    }
    expect(posted).toEqual([]);
    expect(input.value).toBe("not yet");
  });

  test("Stop while nothing is streaming posts nothing and leaves the status alone", () => {
    click($("#input-stop"));
    expect(posted).toEqual([]);
    expect($("#status").textContent).toBe("");
  });

  test("rejecting a HITL card posts reject and records it as rejected", () => {
    dispatch({ type: "hitlInline", requestId: "r10", prompt: "Allow?" });
    const reject = document.querySelector<HTMLButtonElement>(
      'button.hitl-btn[data-decision="reject"]',
    );
    if (reject === null) throw new Error("no reject button");
    click(reject);
    expect(posted.at(-1)).toEqual({ type: "hitlResponse", requestId: "r10", decision: "reject" });
    expect($("#hitl-mount").innerHTML).toContain("Decision recorded: rejected");
  });

  // renderHitlCard and renderChips always write these attributes; the click
  // handler still checks each one, so anything else that ends up on the page
  // with the same classes cannot post a half-formed decision or detach.
  describe("clicks on controls missing what the handler needs", () => {
    function mount(html: string): HTMLElement {
      const host = document.createElement("div");
      host.innerHTML = html;
      document.body.appendChild(host);
      return host;
    }

    test("a decision button with no request id, or an unknown decision, posts nothing", () => {
      const host = mount(
        `<button class="hitl-btn" data-decision="approve">a</button>` +
          `<button class="hitl-btn" data-decision="maybe" data-request-id="r1">b</button>`,
      );
      try {
        for (const b of host.querySelectorAll("button")) click(b);
        expect(posted).toEqual([]);
      } finally {
        host.remove();
      }
    });

    test("a valid decision button outside any card still posts, with no card to replace", () => {
      const host = mount(
        `<button class="hitl-btn" data-decision="approve" data-request-id="r2">ok</button>`,
      );
      try {
        const b = host.querySelector("button");
        if (b === null) throw new Error("no button");
        click(b);
        expect(posted).toEqual([{ type: "hitlResponse", requestId: "r2", decision: "approve" }]);
        expect(host.innerHTML).toContain("data-request-id");
      } finally {
        host.remove();
      }
    });

    test("a remove control with no chip id, or an unknown action button, posts nothing", () => {
      const host = mount(
        `<button class="chip-remove">x</button><button data-action="reloadWindow">r</button>`,
      );
      try {
        for (const b of host.querySelectorAll("button")) click(b);
        expect(posted).toEqual([]);
      } finally {
        host.remove();
      }
    });
  });
});

describe("@ mentions", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function input(): HTMLTextAreaElement {
    return $("#input-text") as HTMLTextAreaElement;
  }

  function type(value: string, caret = value.length): void {
    const el = input();
    el.value = value;
    el.setSelectionRange(caret, caret);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function key(k: string, init: KeyboardEventInit = {}): KeyboardEvent {
    const ev = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
    input().dispatchEvent(ev);
    return ev;
  }

  function lastQuery(): { seq: number; query: string } {
    const q = posted.filter((m) => m.type === "mentionQuery").at(-1);
    if (q?.type !== "mentionQuery") throw new Error("no mentionQuery posted");
    return { seq: q.seq, query: q.query };
  }

  const fileItem = { key: "m1:0", kind: "file" as const, label: "src/attach.ts", description: "" };

  // Types `value`, lets the debounce fire, and answers with `items`.
  function openWith(value: string, items = [fileItem]): void {
    type(value);
    vi.advanceTimersByTime(120);
    dispatch({ type: "mentionResults", seq: lastQuery().seq, items, indexState: "skipped" });
  }

  test("typing @at posts mentionQuery after the debounce", () => {
    type("fix @at");
    vi.advanceTimersByTime(119);
    expect(posted.filter((m) => m.type === "mentionQuery")).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(lastQuery().query).toBe("at");
  });

  test("email address posts nothing", () => {
    type("me@example.com");
    vi.advanceTimersByTime(500);
    expect(posted).toEqual([]);
  });

  test("results open a listbox and set the textarea's ARIA", () => {
    openWith("fix @at");
    expect(document.querySelector('#mention-mount ul[role="listbox"]')).not.toBeNull();
    expect(input().getAttribute("aria-autocomplete")).toBe("list");
    expect(input().getAttribute("aria-controls")).toBe("mention-list");
    expect(input().getAttribute("aria-expanded")).toBe("true");
  });

  test("Enter posts mentionPick for the preselected first row and removes @at", () => {
    openWith("fix @at");
    expect(input().getAttribute("aria-activedescendant")).toBe("mention-opt-0");
    const ev = key("Enter");
    expect(ev.defaultPrevented).toBe(true);
    expect(posted.at(-1)).toEqual({ type: "mentionPick", key: "m1:0" });
    expect(input().value).toBe("fix ");
    expect(input().selectionStart).toBe(4);
    expect($("#mention-mount").innerHTML).toBe("");
    expect(input().getAttribute("aria-expanded")).toBe("false");
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
  });

  test("Tab accepts a highlighted row too, keeping text after the caret", () => {
    type("fix @at please", 7);
    vi.advanceTimersByTime(120);
    dispatch({
      type: "mentionResults",
      seq: lastQuery().seq,
      items: [fileItem],
      indexState: "skipped",
    });
    key("ArrowUp");
    expect(key("Tab").defaultPrevented).toBe(true);
    expect(input().value).toBe("fix  please");
    expect(input().selectionStart).toBe(4);
  });

  test("Enter with only inert rows inserts a newline", () => {
    openWith("fix @zz", []);
    expect($("#mention-mount").textContent).toContain("No matches");
    key("ArrowDown");
    const ev = key("Enter");
    expect(ev.defaultPrevented).toBe(false);
    expect(posted.filter((m) => m.type === "mentionPick" || m.type === "submitAsk")).toEqual([]);
  });

  test("ArrowDown moves off the preselected first row", () => {
    const second = { ...fileItem, key: "m1:1", label: "src/other.ts" };
    openWith("fix @at", [fileItem, second]);
    key("ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toBe("mention-opt-1");
    key("Enter");
    expect(posted.at(-1)).toEqual({ type: "mentionPick", key: "m1:1" });
  });

  test("Tab takes the preselected row; ArrowUp from it wraps to the last", () => {
    const second = { ...fileItem, key: "m1:1", label: "src/other.ts" };
    openWith("fix @at", [fileItem, second]);
    key("ArrowUp");
    expect(input().getAttribute("aria-activedescendant")).toBe("mention-opt-1");
    key("ArrowDown");
    expect(key("Tab").defaultPrevented).toBe(true);
    expect(posted.at(-1)).toEqual({ type: "mentionPick", key: "m1:0" });
  });

  test("after Esc, Enter keeps its default", () => {
    openWith("fix @at");
    key("Escape");
    expect(key("Enter").defaultPrevented).toBe(false);
    expect(posted.filter((m) => m.type === "mentionPick")).toEqual([]);
  });

  test("Esc dismisses until a new @", () => {
    openWith("fix @at");
    expect(key("Escape").defaultPrevented).toBe(true);
    expect($("#mention-mount").innerHTML).toBe("");
    posted.length = 0;
    type("fix @atx");
    vi.advanceTimersByTime(200);
    expect(posted).toEqual([]);
    type("fix @atx @b");
    vi.advanceTimersByTime(120);
    expect(lastQuery().query).toBe("b");
  });

  test("Esc before the dropdown opens dismisses that @ and cancels the pending query", () => {
    type("fix @at");
    key("Escape");
    vi.advanceTimersByTime(300);
    expect(posted.filter((m) => m.type === "mentionQuery")).toEqual([]);
    type("fix @atx");
    vi.advanceTimersByTime(300);
    expect(posted.filter((m) => m.type === "mentionQuery")).toEqual([]);
  });

  test("Esc while results are awaited keeps them from opening the dropdown", () => {
    type("fix @at");
    vi.advanceTimersByTime(120);
    const { seq } = lastQuery();
    key("Escape");
    dispatch({ type: "mentionResults", seq, items: [fileItem], indexState: "skipped" });
    expect($("#mention-mount").innerHTML).toBe("");
  });

  test("stale mentionResults (lower seq) is ignored", () => {
    type("@a");
    vi.advanceTimersByTime(120);
    const first = lastQuery().seq;
    type("@ab");
    vi.advanceTimersByTime(120);
    const second = lastQuery().seq;
    expect(second).toBeGreaterThan(first);
    dispatch({
      type: "mentionResults",
      seq: second,
      items: [{ ...fileItem, label: "fresh.ts" }],
      indexState: "skipped",
    });
    dispatch({
      type: "mentionResults",
      seq: first,
      items: [{ ...fileItem, label: "stale.ts" }],
      indexState: "skipped",
    });
    expect($("#mention-mount").textContent).toContain("fresh.ts");
    expect($("#mention-mount").textContent).not.toContain("stale.ts");
  });

  test("results arriving after the trigger went away are not rendered", () => {
    type("@a");
    vi.advanceTimersByTime(120);
    const { seq } = lastQuery();
    type("@a b");
    dispatch({ type: "mentionResults", seq, items: [fileItem], indexState: "skipped" });
    expect($("#mention-mount").innerHTML).toBe("");
  });

  test("a late reply to a removed trigger does not fill the next trigger's dropdown", () => {
    type("@a");
    vi.advanceTimersByTime(120);
    const { seq } = lastQuery();
    type("fix "); // the trigger goes away while its query is in flight
    type("fix @b"); // a new trigger, whose own query has not been posted yet
    dispatch({
      type: "mentionResults",
      seq,
      items: [{ ...fileItem, label: "old.ts" }],
      indexState: "skipped",
    });
    expect($("#mention-mount").innerHTML).toBe("");
  });

  test("a trigger that moves in one edit closes the old trigger's rows and replies", () => {
    type("@a");
    vi.advanceTimersByTime(120);
    const { seq } = lastQuery();
    dispatch({ type: "mentionResults", seq, items: [fileItem], indexState: "skipped" });
    expect($("#mention-mount").innerHTML).not.toBe("");
    type("@a @b"); // pasted: the active `@` moves from 0 to 3 in one input event
    expect($("#mention-mount").innerHTML).toBe("");
    dispatch({ type: "mentionResults", seq, items: [fileItem], indexState: "skipped" });
    expect($("#mention-mount").innerHTML).toBe("");
  });

  test("rows stay on screen while the same trigger's next query is in flight", () => {
    openWith("@a");
    type("@ab");
    vi.advanceTimersByTime(120);
    expect($("#mention-mount").textContent).toContain("src/attach.ts");
  });

  test("the active option is scrolled into view", () => {
    const items = Array.from({ length: 13 }, (_, i) => ({
      ...fileItem,
      key: `m1:${i}`,
      label: `f${i}.ts`,
    }));
    const scrolled: string[] = [];
    const proto = HTMLElement.prototype as unknown as { scrollIntoView?: unknown };
    const original = proto.scrollIntoView;
    proto.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.id);
    };
    try {
      openWith("@f", items);
      key("ArrowUp"); // wraps to the last row
      expect(scrolled.at(-1)).toBe("mention-opt-12");
      key("ArrowDown"); // wraps to the first
      expect(scrolled.at(-1)).toBe("mention-opt-0");
    } finally {
      proto.scrollIntoView = original;
    }
  });

  test("Ctrl+Enter submits and does not pick", () => {
    openWith("fix @at");
    key("ArrowDown");
    key("Enter", { ctrlKey: true });
    expect(posted.filter((m) => m.type === "mentionPick")).toEqual([]);
    expect(posted.at(-1)).toEqual({ type: "submitAsk", text: "fix @at" });
    expect($("#mention-mount").innerHTML).toBe("");
  });

  test("mousedown on a row picks without blurring", () => {
    input().focus();
    openWith("fix @at");
    const row = document.querySelector('#mention-mount li[role="option"]');
    if (row === null) throw new Error("no option row");
    const ev = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    row.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(posted.at(-1)).toEqual({ type: "mentionPick", key: "m1:0" });
    expect(document.activeElement).toBe(input());
    expect(input().value).toBe("fix ");
  });

  test("blur closes the dropdown", () => {
    openWith("fix @at");
    input().dispatchEvent(new FocusEvent("blur"));
    expect($("#mention-mount").innerHTML).toBe("");
  });

  test("Enter during IME composition is left to the composition", () => {
    openWith("fix @at");
    key("ArrowDown");
    const ev = key("Enter", { isComposing: true });
    expect(ev.defaultPrevented).toBe(false);
    expect($("#mention-mount").innerHTML).not.toBe("");
  });

  test("results for a query posted before a reset are ignored", () => {
    type("fix @at");
    vi.advanceTimersByTime(120);
    const stale = lastQuery().seq;
    dispatch({ type: "reset" });
    type("x @q");
    dispatch({ type: "mentionResults", seq: stale, items: [fileItem], indexState: "skipped" });
    expect($("#mention-mount").innerHTML).toBe("");
  });

  test("reset closes an open dropdown and cancels a pending query", () => {
    openWith("fix @at");
    dispatch({ type: "reset" });
    expect($("#mention-mount").innerHTML).toBe("");
    expect(input().getAttribute("aria-expanded")).toBe("false");
    posted.length = 0;
    type("x @q");
    dispatch({ type: "reset" });
    vi.advanceTimersByTime(200);
    expect(posted).toEqual([]);
  });
});

describe("suggested chip", () => {
  test("suggestion click posts acceptSuggestion with its gen", () => {
    dispatch({ type: "suggestion", gen: 7, chip: { label: "src/foo.ts" } });
    const chip = document.querySelector("#suggest-mount button.chip-suggest");
    if (chip === null) throw new Error("no suggestion chip");
    expect(chip.textContent).toContain("src/foo.ts");
    click(chip);
    expect(posted.at(-1)).toEqual({ type: "acceptSuggestion", gen: 7 });
  });

  test("a suggestion without a chip clears the mount", () => {
    dispatch({ type: "suggestion", gen: 1, chip: { label: "a.ts" } });
    dispatch({ type: "suggestion", gen: 2 });
    expect($("#suggest-mount").innerHTML).toBe("");
  });

  test("reset keeps the suggestion the host posted just before it", () => {
    // The host posts the new conversation's suggestion before its reset.
    dispatch({ type: "suggestion", gen: 3, chip: { label: "a.ts" } });
    dispatch({ type: "reset" });
    expect($("#suggest-mount").textContent).toContain("a.ts");
  });
});

describe("drop onto the composer", () => {
  function dragEvent(type: string, data: Record<string, string>): Event {
    const ev = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "dataTransfer", {
      value: { types: Object.keys(data), getData: (t: string) => data[t] ?? "" },
    });
    return ev;
  }

  test("drop with a uri-list posts dropFiles and leaves the textarea unchanged", () => {
    const input = $("#input-text") as HTMLTextAreaElement;
    input.value = "keep me";
    const over = dragEvent("dragover", { "text/uri-list": "" });
    input.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    const drop = dragEvent("drop", {
      "text/uri-list": "file:///w/a.ts\r\n# comment\r\nhttps://x.test/\r\nfile:///w/b.ts",
      "text/plain": "file:///w/a.ts",
    });
    input.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
    expect(posted.at(-1)).toEqual({
      type: "dropFiles",
      uris: ["file:///w/a.ts", "file:///w/b.ts"],
    });
    expect(input.value).toBe("keep me");
  });

  test("falls back to VS Code's own uri-list type", () => {
    $("#footer").dispatchEvent(
      dragEvent("drop", { "application/vnd.code.uri-list": "file:///w/c.ts" }),
    );
    expect(posted.at(-1)).toEqual({ type: "dropFiles", uris: ["file:///w/c.ts"] });
  });

  test("a drop with no file URIs posts nothing", () => {
    $("#footer").dispatchEvent(dragEvent("drop", { "text/uri-list": "https://x.test/" }));
    expect(posted).toEqual([]);
  });

  test("hover state follows the drag depth across child elements", () => {
    const footer = $("#footer");
    const kind = { "text/uri-list": "" };
    footer.dispatchEvent(dragEvent("dragenter", kind));
    $("#input-text").dispatchEvent(dragEvent("dragenter", kind));
    footer.dispatchEvent(dragEvent("dragleave", kind));
    expect(footer.classList.contains("drop-hover")).toBe(true);
    footer.dispatchEvent(dragEvent("dragleave", kind));
    expect(footer.classList.contains("drop-hover")).toBe(false);
    footer.dispatchEvent(dragEvent("dragenter", kind));
    footer.dispatchEvent(dragEvent("drop", { "text/uri-list": "file:///w/a.ts" }));
    expect(footer.classList.contains("drop-hover")).toBe(false);
  });
});
