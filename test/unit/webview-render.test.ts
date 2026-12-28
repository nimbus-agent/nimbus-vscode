// @vitest-environment jsdom
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

const TEST_SOCKET_PATH = join(tmpdir(), `nimbus-render-${process.pid}.sock`);

import {
  escapeHtml,
  renderChips,
  renderEmptyState,
  renderHitlCard,
  renderMarkdown,
  renderMentionList,
  renderSubTaskRow,
  renderSuggestion,
  renderTurn,
  renderTurnChips,
} from "../../src/chat/webview/render.js";

describe("escapeHtml", () => {
  test("escapes the five HTML metacharacters", () => {
    expect(escapeHtml(`<a href="x">'tag&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;tag&amp;&#39;&lt;/a&gt;",
    );
  });
  test("returns the string unchanged when nothing needs escaping", () => {
    expect(escapeHtml("hello world")).toBe("hello world");
  });
});

describe("renderMarkdown", () => {
  test("returns empty string for empty input", () => {
    expect(renderMarkdown("")).toBe("");
  });
  test("renders fenced code blocks as <pre><code>", () => {
    const html = renderMarkdown("```js\nconst x = 1;\n```");
    expect(html).toMatch(/<pre>/);
    expect(html).toMatch(/<code class="language-js">/);
    expect(html).toContain("const x = 1;");
  });
  test("renders inline code as <code>", () => {
    const html = renderMarkdown("hello `world`");
    expect(html).toMatch(/<code>world<\/code>/);
  });
  test("renders newlines as <br> with breaks: true", () => {
    const html = renderMarkdown("line one\nline two");
    expect(html).toMatch(/<br>/);
  });
  // An assistant turn is model output, so untrusted: marked turns it into HTML,
  // and DOMPurify is the only thing between that HTML and the webview's DOM.
  // Every other case here is about formatting, so without this one a DOMPurify
  // bump that left the sanitizer inert would pass the suite — and inert is its
  // failure mode: `sanitize` hands its input back untouched when it finds no
  // usable DOM to work with.
  test("strips script, inline event handlers and javascript: links from model output", () => {
    const html = renderMarkdown(
      [
        "<script>alert(1)</script>",
        "",
        'look <img src="x" onerror="alert(2)"> and [click](javascript:alert(3))',
      ].join("\n"),
    );
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/onerror/i);
    expect(html).not.toMatch(/javascript:/i);
    // Sanitized, not emptied: the harmless parts of the same markup survive.
    expect(html).toContain('<img src="x">');
    expect(html).toContain(">click</a>");
  });
});

describe("renderTurn", () => {
  test("user turn escapes content and uses a <pre> block", () => {
    const html = renderTurn({ role: "user", text: "<script>alert(1)</script>" });
    expect(html).toContain('<article class="turn turn-user">');
    expect(html).toContain('<pre class="user-text">');
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toMatch(/<script[\s>]/i);
    expect(html).not.toMatch(/<\/script>/i);
  });
  test("assistant turn renders markdown", () => {
    const html = renderTurn({ role: "assistant", text: "**bold**" });
    expect(html).toContain('<article class="turn turn-assistant">');
    expect(html).toContain("<strong>bold</strong>");
  });
  test("includes a <time> stamp when timestamp is provided", () => {
    const html = renderTurn({ role: "user", text: "hi", timestamp: 1700000000000 });
    expect(html).toMatch(/<time datetime=/);
  });
});

describe("renderHitlCard", () => {
  test("includes prompt + Approve/Reject buttons + escaped requestId", () => {
    const html = renderHitlCard({
      requestId: 'req"1',
      prompt: "Delete <i>foo.txt</i>?",
    });
    expect(html).toContain('data-request-id="req&quot;1"');
    expect(html).toContain("Delete &lt;i&gt;foo.txt&lt;/i&gt;?");
    expect(html).toContain('data-decision="approve"');
    expect(html).toContain('data-decision="reject"');
  });
  test("renders details JSON when provided, omits the block when undefined", () => {
    const withDetails = renderHitlCard({
      requestId: "r",
      prompt: "p",
      details: { file: "/etc/passwd" },
    });
    expect(withDetails).toContain('class="hitl-details"');
    expect(withDetails).toContain("/etc/passwd");
    const withoutDetails = renderHitlCard({ requestId: "r", prompt: "p" });
    expect(withoutDetails).not.toContain("hitl-details");
  });
  test("shows a character that hides or reorders text as an escape", () => {
    const html = renderHitlCard({
      requestId: "r",
      prompt: "Send to\u202E moc.live?",
      details: { to: "ops\u200B" },
    });
    expect(html).toContain(String.raw`Send to\u202e moc.live?`);
    expect(html).toContain(String.raw`ops\u200b`);
    expect(html).not.toMatch(/[\u202E\u200B]/);
  });
});

describe("renderSubTaskRow", () => {
  test("renders id + status, percentage when progress provided", () => {
    const row = renderSubTaskRow({ subTaskId: "t1", status: "running", progress: 0.42 });
    expect(row).toContain('data-subtask-id="t1"');
    expect(row).toContain(">running<");
    expect(row).toContain("42%");
  });
  test("omits percentage block when progress not provided", () => {
    const row = renderSubTaskRow({ subTaskId: "t1", status: "queued" });
    expect(row).not.toContain("subtask-pct");
  });
});

describe("renderChips", () => {
  test("a sent chip shows its label and character count", () => {
    const html = renderChips(
      [{ id: "a1", label: "src/a.ts", detail: "", state: "sent", chars: 20 }],
      20,
      true,
    );
    expect(html).toContain("src/a.ts");
    expect(html).toContain("20");
  });

  test("a refused chip says why, and carries no count", () => {
    const html = renderChips(
      [
        {
          id: "a1",
          label: ".env",
          detail: "possible secret · not sent",
          state: "refused",
          chars: 0,
        },
      ],
      0,
      true,
    );
    expect(html).toContain("possible secret · not sent");
  });

  test("provisional chips say the size is an estimate; resolved ones do not", () => {
    const chip = { id: "a1", label: "a.ts", detail: "", state: "sent" as const, chars: 20 };
    expect(renderChips([chip], 20, true)).toContain("estimated");
    expect(renderChips([chip], 20, false)).not.toContain("estimated");
  });

  test("no attachments renders nothing at all", () => {
    expect(renderChips([], 0, true)).toBe("");
  });

  test("escapes a label an attacker could control (a repo file named to inject markup)", () => {
    const html = renderChips(
      [{ id: "a1", label: `<img src=x onerror=alert(1)>`, detail: "", state: "sent", chars: 3 }],
      3,
      false,
    );
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  test("a remove button carries the chip's id for detachContext", () => {
    const html = renderChips(
      [{ id: "a7", label: "a.ts", detail: "", state: "sent", chars: 3 }],
      3,
      false,
    );
    expect(html).toContain('<button class="chip-remove" data-id="a7"');
  });
});

describe("renderTurnChips", () => {
  test("renders sent-turn chips with no total line and no id field required", () => {
    const html = renderTurnChips([{ label: "src/a.ts", detail: "", state: "sent", chars: 20 }]);
    expect(html).toContain("src/a.ts");
    expect(html).toContain("20");
    expect(html).not.toContain("chip-total");
  });

  test("carries the turn-chips class, whose remove control markup is present but CSS-hidden, not omitted", () => {
    const html = renderTurnChips([{ label: "a.ts", detail: "", state: "sent", chars: 3 }]);
    expect(html).toContain('class="chips turn-chips"');
    expect(html).toContain("chip-remove");
  });

  test("no attachments renders nothing at all", () => {
    expect(renderTurnChips([])).toBe("");
  });
});

describe("renderEmptyState", () => {
  test("no-transcript variant", () => {
    const html = renderEmptyState({ sub: "no-transcript" });
    expect(html).toContain("empty-no-transcript");
    expect(html).toContain("Nothing yet");
    expect(html).toContain("Cmd/Ctrl+Enter");
  });
  test("disconnected variant includes startGateway action and socketPath", () => {
    const html = renderEmptyState({
      sub: "disconnected",
      socketPath: TEST_SOCKET_PATH,
    });
    expect(html).toContain("empty-disconnected");
    expect(html).toContain('data-action="startGateway"');
    expect(html).toContain(TEST_SOCKET_PATH);
  });
  test("permission-denied variant includes openLogs action", () => {
    const html = renderEmptyState({ sub: "permission-denied" });
    expect(html).toContain("empty-permission-denied");
    expect(html).toContain('data-action="openLogs"');
    expect(html).not.toContain("Socket:");
  });
  test("disconnected with no known socket omits the socket line rather than printing an empty one", () => {
    const html = renderEmptyState({ sub: "disconnected", socketPath: "" });
    expect(html).toContain('data-action="startGateway"');
    expect(html).not.toContain("Socket:");
  });
  test("permission-denied names the socket it could not open, escaped", () => {
    const html = renderEmptyState({
      sub: "permission-denied",
      socketPath: "/run/<user>/nimbus.sock",
    });
    expect(html).toContain(
      '<p class="muted">Socket: <code>/run/&lt;user&gt;/nimbus.sock</code></p>',
    );
    expect(html).not.toContain("<user>");
  });
});

describe("renderMentionList", () => {
  const file = (n: number, label = `src/f${n}.ts`) => ({
    key: `m1:${n}`,
    kind: "file" as const,
    label,
    description: "",
  });
  const idx = (n: number) => ({
    key: `m1:${n}`,
    kind: "index" as const,
    label: `Item ${n}`,
    description: "github · issue",
  });

  function parse(html: string): HTMLElement {
    const host = document.createElement("div");
    host.innerHTML = html;
    return host;
  }

  test("is a listbox whose selectable rows are options with ids and keys", () => {
    const host = parse(renderMentionList([file(0), file(1)], "skipped", -1));
    const list = host.querySelector('ul[role="listbox"]#mention-list');
    expect(list).not.toBeNull();
    const opts = host.querySelectorAll('li[role="option"]');
    expect(opts).toHaveLength(2);
    expect(opts[0]?.id).toBe("mention-opt-0");
    expect(opts[1]?.getAttribute("data-key")).toBe("m1:1");
    expect(host.querySelector('[aria-selected="true"]')).toBeNull();
  });

  test("marks the active row selected", () => {
    const host = parse(renderMentionList([file(0), file(1)], "skipped", 1));
    expect(host.querySelector('[aria-selected="true"]')?.id).toBe("mention-opt-1");
  });

  test("escapes a label an attacker could control", () => {
    const html = renderMentionList([file(0, "<img src=x onerror=1>")], "skipped", -1);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(parse(html).querySelector("img")).toBeNull();
  });

  test("puts file rows first, then a from-index separator, then index rows", () => {
    const host = parse(renderMentionList([idx(1), file(0)], "ok", -1));
    const rows = [...host.querySelectorAll("li")];
    expect(rows.map((r) => r.getAttribute("role"))).toEqual(["option", "presentation", "option"]);
    expect(rows[0]?.textContent).toContain("src/f0.ts");
    expect(rows[1]?.textContent).toContain("from index");
    expect(rows[2]?.textContent).toContain("Item 1");
    expect(rows[2]?.textContent).toContain("github · issue");
    expect(rows[2]?.id).toBe("mention-opt-1");
  });

  test("shows the separator and an inert Index unavailable row when the index is unavailable", () => {
    const host = parse(renderMentionList([file(0)], "unavailable", -1));
    expect(host.textContent).toContain("from index");
    const inert = [...host.querySelectorAll('li[aria-disabled="true"]')];
    expect(inert).toHaveLength(1);
    expect(inert[0]?.textContent).toContain("Index unavailable");
    expect(inert[0]?.hasAttribute("data-key")).toBe(false);
    expect(host.textContent).not.toContain("No matches");
  });

  test("no separator when there are no index rows and the index is not unavailable", () => {
    for (const state of ["ok", "skipped"] as const) {
      expect(renderMentionList([file(0)], state, -1)).not.toContain("from index");
    }
  });

  test("an empty result is one inert No matches row, unless the index is unavailable", () => {
    const host = parse(renderMentionList([], "ok", -1));
    const rows = host.querySelectorAll("li");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("No matches");
    expect(rows[0]?.getAttribute("aria-disabled")).toBe("true");
    expect(rows[0]?.hasAttribute("data-key")).toBe(false);
    expect(renderMentionList([], "unavailable", -1)).not.toContain("No matches");
  });
});

describe("renderSuggestion", () => {
  test("renders nothing without a chip", () => {
    expect(renderSuggestion(undefined)).toBe("");
  });

  test("renders a dashed + chip button with the label escaped", () => {
    const html = renderSuggestion({ label: "<img src=x onerror=1>" });
    expect(html).toContain('class="chip-suggest"');
    expect(html).toContain('title="Attach this file"');
    expect(html).toContain('type="button"');
    expect(html).not.toContain("<img");
    expect(html).toContain("+ &lt;img");
  });
});
