// @vitest-environment jsdom
import { describe, expect, test } from "vitest";

import {
  escapeHtml,
  renderOffers,
  renderSections,
  renderSignals,
} from "../../src/context/webview/render.js";

const section = {
  id: "problems" as const,
  title: "Problems",
  rows: [{ label: "Line 3: boom", iconId: "error" }],
};

describe("escapeHtml", () => {
  test("escapes the five HTML metacharacters", () => {
    expect(escapeHtml(`<a href="x">'y&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;y&amp;&#39;&lt;/a&gt;",
    );
  });
});

describe("renderSections", () => {
  test("renders a row per finding", () => {
    const html = renderSections([section]);
    expect(html).toContain("Problems");
    expect(html).toContain("Line 3: boom");
  });

  test("a finished section with no rows and no wording of its own falls back to a generic line", () => {
    const html = renderSections([{ id: "related", title: "Related", rows: [] }]);
    expect(html).toContain('<p class="empty">Nothing to show.</p>');
    expect(html).not.toContain("Loading…");
  });

  test("renders the empty text instead of rows when there are none", () => {
    const html = renderSections([
      { id: "git", title: "Git", rows: [], empty: "No git repository here." },
    ]);
    expect(html).toContain("No git repository here.");
  });

  test("escapes a diagnostic message rather than trusting it as markup", () => {
    const nasty = { ...section, rows: [{ label: "<img src=x onerror=alert(1)>" }] };
    expect(renderSections([nasty])).not.toContain("<img");
  });

  // The row still CARRIES an iconId — the sidebar tree views draw the same ids
  // as ThemeIcons — but no codicon font ships with this webview, so a
  // `<span class="codicon …">` would render as an empty element and a stray
  // flex gap before every label. Pinned so re-adding one has to ship the font.
  test("renders no icon markup, because no codicon font ships with the panel", () => {
    expect(renderSections([section])).not.toContain("codicon");
  });

  test("a suppressWhenEmpty section with no rows renders nothing at all", () => {
    const html = renderSections([
      { id: "connectors", title: "Sources", rows: [], suppressWhenEmpty: true },
    ]);
    expect(html).toBe("");
  });

  test("a section without the flag still renders its empty text", () => {
    const html = renderSections([
      { id: "git", title: "Git", rows: [], empty: "No git repository here." },
    ]);
    expect(html).toContain("No git repository here.");
  });

  test("a suppressWhenEmpty section WITH rows renders normally", () => {
    const html = renderSections([
      {
        id: "connectors",
        title: "Sources",
        rows: [{ label: "github", detail: "sync failing" }],
        suppressWhenEmpty: true,
      },
    ]);
    expect(html).toContain("Sources");
    expect(html).toContain("github");
  });
});

describe("renderSections loading state", () => {
  test("renders a loading line for a section still in flight", () => {
    const html = renderSections([{ id: "blame", title: "History", rows: [], loading: true }]);
    expect(html).toContain("Loading…");
  });

  test("prefers rows over the loading line once they arrive", () => {
    const html = renderSections([
      { id: "blame", title: "History", rows: [{ label: "Ada" }], loading: true },
    ]);
    expect(html).toContain("Ada");
    expect(html).not.toContain("Loading…");
  });
});

describe("renderOffers", () => {
  test("carries the command and its pre-filled target on the button", () => {
    const html = renderOffers([
      {
        briefId: "why",
        label: "Why is this here?",
        iconId: "history",
        command: "nimbus.brief.why",
        args: [{ ref: "src/a.ts", line: 4 }],
      },
    ]);
    expect(html).toContain("nimbus.brief.why");
    expect(html).toContain("src/a.ts");
    expect(html).toContain("Why is this here?");
  });

  test("renders nothing but a note when no brief fits", () => {
    expect(renderOffers([])).toContain("Open a file");
  });

  test("renders no icon markup on a button either", () => {
    const html = renderOffers([
      {
        briefId: "huddle",
        label: "Team huddle",
        iconId: "organization",
        command: "nimbus.brief.huddle",
      },
    ]);
    expect(html).not.toContain("codicon");
    expect(html).toContain("Team huddle");
  });
});

describe("renderSignals", () => {
  test("marks unsaved edits so blame is never read as authoritative", () => {
    expect(renderSignals({ sections: [section], isDirty: true })).toContain("Unsaved edits");
  });

  test("says nothing about unsaved edits for a clean file", () => {
    expect(renderSignals({ sections: [section], isDirty: false })).not.toContain("Unsaved edits");
  });

  test("carries no offer markup — the offers render into their own mount", () => {
    expect(renderSignals({ sections: [section], isDirty: false })).not.toContain("button");
  });
});

describe("clickable rows", () => {
  const plain = { id: "git", title: "Git", rows: [{ label: "main" }] } as const;

  test("a row with no command renders exactly as before", () => {
    expect(renderSections([plain])).toBe(
      '<section class="signal" data-signal="git"><h2>Git</h2><ul class="rows"><li class="row"><span class="label">main</span></li></ul></section>',
    );
  });

  test("a row with a command renders a button carrying the command and its arguments", () => {
    const html = renderSections([
      {
        id: "problems",
        title: "Problems",
        rows: [
          {
            label: "Line 5: boom",
            detail: "ts",
            command: {
              id: "nimbus.context.goToProblem",
              args: [{ ref: "a", line: 4, character: 0 }],
            },
          },
        ],
      },
    ]);
    const doc = new DOMParser().parseFromString(html, "text/html");
    const button = doc.querySelector("li.row > button.row-action");
    expect(button?.getAttribute("data-command")).toBe("nimbus.context.goToProblem");
    expect(JSON.parse(button?.getAttribute("data-args") ?? "")).toEqual([
      { ref: "a", line: 4, character: 0 },
    ]);
    expect(button?.querySelector(".detail")?.textContent).toBe("ts");
  });

  test("a hostile label or argument stays inert text", () => {
    const args = [{ ref: '"><script>alert(1)</script>', line: 0, character: 0 }];
    const html = renderSections([
      {
        id: "problems",
        title: "Problems",
        rows: [{ label: "<img src=x onerror=alert(1)>", command: { id: "x", args } }],
      },
    ]);
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelector("img")).toBeNull();
    expect(doc.querySelector("script")).toBeNull();
    expect(JSON.parse(doc.querySelector("button")?.getAttribute("data-args") ?? "")).toEqual(args);
  });
});

describe("an offer's arguments survive the data attribute", () => {
  test('a branch named a"b<c&d round-trips exactly', () => {
    const args = [{ ref: 'a"b<c&d' }];
    const html = renderOffers([
      {
        briefId: "preflight",
        label: "Safe to deploy?",
        iconId: "rocket",
        command: "nimbus.brief.preflight",
        args,
      },
    ]);
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(JSON.parse(doc.querySelector("button")?.getAttribute("data-args") ?? "")).toEqual(args);
  });
});
