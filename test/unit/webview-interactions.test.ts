// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, test } from "vitest";

import type { WebviewToExtension } from "../../src/chat/chat-protocol.js";
import { $, dispatch, mountChatWebview } from "./helpers/chat-webview-shell.js";

const posted: WebviewToExtension[] = [];

function btn(sel: string): HTMLButtonElement {
  return $(sel) as HTMLButtonElement;
}

function click(el: Element): void {
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

beforeAll(() => mountChatWebview(posted));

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

  test("two approvals waiting at once can both be answered", () => {
    dispatch({ type: "hitlInline", requestId: "a", prompt: "First?" });
    dispatch({ type: "hitlInline", requestId: "b", prompt: "Second?" });
    dispatch({ type: "hitlInline", requestId: "b", prompt: "Second again?" });
    const cards = [...document.querySelectorAll<HTMLElement>(".hitl-card")];
    expect(cards.map((c) => c.dataset["requestId"])).toEqual(["a", "b"]);
    expect($("#hitl-mount").innerHTML).toContain("Second again?");
  });

  test("waiting for an approval shows in the status until the answer goes on", () => {
    dispatch({ type: "waitingForApproval" });
    expect($("#status").textContent).toBe("");
    dispatch({ type: "userMessage", text: "q" });
    dispatch({ type: "waitingForApproval" });
    expect($("#status").textContent).toBe("Waiting for your approval…");
    expect(btn("#input-stop").disabled).toBe(false);
    dispatch({ type: "token", text: "a" });
    expect($("#status").textContent).toBe("Streaming…");
    dispatch({ type: "waitingForApproval" });
    dispatch({ type: "done", reply: "a", sessionId: "s" });
    expect($("#status").textContent).toBe("");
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
    // A listener that throws does not make dispatchEvent throw, so the document is what is checked.
    const before = document.body.innerHTML;
    dispatch({ type: "themeChange" });
    expect(document.body.innerHTML).toBe(before);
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

  test("a drag that carries no URIs is left to the browser", () => {
    const footer = $("#footer");
    // Dragged text, and an event with no dataTransfer at all.
    for (const make of [
      (type: string) => dragEvent(type, { "text/plain": "hello" }),
      (type: string) => new Event(type, { bubbles: true, cancelable: true }),
    ]) {
      for (const type of ["dragenter", "dragover", "drop"]) {
        const ev = make(type);
        footer.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(false);
      }
      expect(footer.classList.contains("drop-hover")).toBe(false);
      footer.dispatchEvent(make("dragleave"));
    }
    // The ignored leaves did not push the depth below zero.
    footer.dispatchEvent(dragEvent("dragenter", { "text/uri-list": "" }));
    expect(footer.classList.contains("drop-hover")).toBe(true);
    footer.dispatchEvent(dragEvent("dragleave", { "text/uri-list": "" }));
    expect(posted).toEqual([]);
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
