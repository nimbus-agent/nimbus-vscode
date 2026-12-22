// @vitest-environment jsdom
// The composer @ mention list.

import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { WebviewToExtension } from "../../src/chat/chat-protocol.js";
import { $, dispatch, mountChatWebview } from "./helpers/chat-webview-shell.js";

const posted: WebviewToExtension[] = [];

beforeAll(() => mountChatWebview(posted));

beforeEach(() => {
  posted.length = 0;
  // reset restores a clean, non-streaming shell between tests.
  dispatch({ type: "reset" });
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

  test("results for a composer with no active @ are ignored, however new their seq", () => {
    type("plain text");
    dispatch({ type: "mentionResults", seq: 9999, items: [fileItem], indexState: "skipped" });
    expect($("#mention-mount").innerHTML).toBe("");
  });

  function keyup(k: string): void {
    input().dispatchEvent(new KeyboardEvent("keyup", { key: k, bubbles: true }));
  }
  const queries = () => posted.filter((m) => m.type === "mentionQuery");

  test("a keyup that leaves the trigger as it was does not ask again", () => {
    openWith("fix @at");
    keyup("ArrowLeft"); // same caret, same query
    vi.advanceTimersByTime(300);
    expect(queries()).toHaveLength(1);
  });

  test("typing on before the debounce ends asks only for the newest query", () => {
    type("@a");
    vi.advanceTimersByTime(60);
    type("@ab");
    vi.advanceTimersByTime(300);
    expect(queries()).toEqual([expect.objectContaining({ query: "ab" })]);
  });

  test("moving the caret out of the trigger closes the list on keyup", () => {
    openWith("fix @at");
    input().setSelectionRange(2, 2);
    keyup("ArrowLeft");
    expect($("#mention-mount").innerHTML).toBe("");
  });

  test("the keyup of a list key does not re-read the trigger", () => {
    openWith("fix @at");
    input().setSelectionRange(2, 2);
    keyup("ArrowDown");
    expect($("#mention-mount").innerHTML).not.toBe("");
  });

  test("an ordinary key is left to the textarea while the list is open", () => {
    openWith("fix @at");
    expect(key("x").defaultPrevented).toBe(false);
    expect($("#mention-mount").innerHTML).not.toBe("");
  });

  test("mousedown off a row picks nothing and lets the press through", () => {
    openWith("fix @zz", []);
    const ev = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    $("#mention-mount").dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(posted.filter((m) => m.type === "mentionPick")).toEqual([]);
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
