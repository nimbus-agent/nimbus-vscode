import { describe, expect, test } from "vitest";
import { createBriefCommands } from "../../src/briefs/commands.js";
import { EgressCancelled } from "../../src/egress/gated-client.js";
import type { Logger } from "../../src/logging.js";
import { harness } from "./helpers/briefs-commands-harness.js";

describe("brief commands", () => {
  // The fixture editor's cursor sits on active.line 6 (VS Code, 0-based), which
  // is line 7 in the gutter and therefore line 7 on the wire.
  test("why reads the cursor line and sends a repo-relative, 1-based ref", async () => {
    const h = harness();
    await createBriefCommands(h.deps).why();
    expect(h.calls[0]?.brief).toBe("why");
    expect(h.calls[0]?.params).toEqual({ ref: "src/a.ts", line: 7 });
  });

  test("the manifest names the same line the params carry", async () => {
    const h = harness();
    await createBriefCommands(h.deps).why();
    const sent = h.calls[0]?.meta as { files: Array<{ name: string }> } | undefined;
    expect(sent?.files[0]?.name).toBe("src/a.ts:7");
  });

  test("why prefers pre-resolved args over the active editor", async () => {
    const h = harness();
    await createBriefCommands(h.deps).why({ ref: "src/other.ts", line: 99 });
    expect(h.calls[0]?.params).toEqual({ ref: "src/other.ts", line: 100 });
  });

  test("the manifest names the path and says contents are not sent", async () => {
    const h = harness();
    await createBriefCommands(h.deps).ghost();
    expect(h.calls[0]?.meta).toEqual({
      action: "Who knew this code? (agents.ghost)",
      files: [{ name: "src/a.ts", note: "the extension sends this path, not the file's contents" }],
      omissions: [],
    });
  });

  test("ownership sends the repo-relative path, not the workspace-relative one", async () => {
    const h = harness({
      repoRelative: async (f) => (f === "/home/dev/proj/src/a.ts" ? "src/pay.ts" : undefined),
    });
    await createBriefCommands(h.deps).ownership();
    expect(h.calls[0]?.brief).toBe("ownership");
    expect(h.calls[0]?.params).toEqual({ path: "src/pay.ts" });
    expect(h.calls[0]?.meta).toEqual({
      action: "Who owns this? (agents.ownership)",
      files: [
        { name: "src/pay.ts", note: "the extension sends this path, not the file's contents" },
      ],
      omissions: [],
    });
    expect(h.opened[0]?.title).toBe("Nimbus — Who owns this?.md");
  });

  test("ownership falls back to the workspace-relative path outside a repository", async () => {
    const h = harness();
    await createBriefCommands(h.deps).ownership();
    expect(h.calls[0]?.params).toEqual({ path: "src/a.ts" });
  });

  test("ownership without an editor asks for a file and sends nothing", async () => {
    const h = harness({ activeEditor: () => undefined });
    await createBriefCommands(h.deps).ownership();
    expect(h.calls).toEqual([]);
    expect(h.infos).toEqual(['Nimbus: Open a file to run "Who owns this?".']);
  });

  test("huddle needs no editor and sends no files", async () => {
    const h = harness({ activeEditor: () => undefined });
    await createBriefCommands(h.deps).huddle();
    expect(h.calls[0]?.brief).toBe("huddle");
    expect(h.calls[0]?.meta).toEqual({
      action: "Team huddle (agents.huddle)",
      files: [],
      omissions: [],
    });
  });

  test("a file-scoped brief without an editor tells the user instead of throwing", async () => {
    const h = harness({ activeEditor: () => undefined });
    await createBriefCommands(h.deps).conflicts();
    expect(h.calls).toEqual([]);
    expect(h.infos[0]).toContain("Open a file");
  });

  test("a disconnected client is reported, not thrown", async () => {
    const h = harness({ briefs: () => undefined });
    await createBriefCommands(h.deps).why();
    expect(h.errors[0]).toContain("not connected");
  });

  test("the result opens in a read-only tab named for the brief", async () => {
    const h = harness();
    await createBriefCommands(h.deps).conflicts();
    expect(h.opened[0]?.title).toBe("Nimbus — Who else is touching this?.md");
    expect(h.opened[0]?.content).toContain(
      "No teammate shared a pull request, ticket or commit that mentions `src/a.ts`.",
    );
  });

  test("cancelling at the gate is silent", async () => {
    const h = harness({}, new EgressCancelled());
    await createBriefCommands(h.deps).why();
    expect(h.errors).toEqual([]);
    expect(h.opened).toEqual([]);
  });

  test("a failure surfaces the message verbatim and offers Retry", async () => {
    const h = harness({}, new Error("gateway: no index for that repo"));
    await createBriefCommands(h.deps).why();
    expect(h.errors[0]).toContain("gateway: no index for that repo");
    expect(h.actions).toContain("Retry");
  });

  test("a post-send failure does not report the brief as failed", async () => {
    const logErrors: string[] = [];
    const h = harness({
      log: {
        error: (m: string) => logErrors.push(m),
        warn: () => undefined,
        info: () => undefined,
        debug: () => undefined,
      } as unknown as Logger,
      openReadonly: async () => {
        throw new Error("tab failed to open");
      },
    });
    await createBriefCommands(h.deps).why();
    // The send itself succeeded — this must not look like a send failure: no
    // "failed" message, no Retry offered (a retry here would re-send an
    // already-successful brief). The failure is logged instead.
    expect(h.errors).toEqual([]);
    expect(h.actions).toEqual([]);
    expect(logErrors[0]).toContain("tab failed to open");
  });

  test("Retry re-runs with the same resolved args, so nothing is re-derived", async () => {
    const seen: unknown[] = [];
    let attempts = 0;
    // Answer "Retry" once, then dismiss, so the recursion terminates.
    const h = harness({
      window: {
        showErrorMessage: async (_m: string, _o?: unknown, ...items: string[]) =>
          items.includes("Retry") && attempts < 2 ? "Retry" : undefined,
        showInformationMessage: async () => undefined,
      } as never,
      briefs: () =>
        ({
          why: async (params: unknown) => {
            attempts += 1;
            seen.push(params);
            throw new Error("boom");
          },
        }) as never,
    });
    await createBriefCommands(h.deps).why({ ref: "src/a.ts", line: 3 });
    expect(attempts).toBe(2);
    expect(seen).toEqual([
      { ref: "src/a.ts", line: 4 },
      { ref: "src/a.ts", line: 4 },
    ]);
  });
});

describe("a brief whose send yields nothing opens no tab", () => {
  // Each brief has its own `brief === undefined` return. Without it, a
  // disconnected or cancelled send hands `undefined` to the renderer, which
  // throws inside afterSend — and afterSend LOGS "succeeded but the follow-up
  // failed", a false claim about a send that never happened. `opened` alone
  // cannot tell the two apart (a throwing renderer opens nothing either way),
  // so these tests also assert that nothing reached the error log.
  function recordingLog(): { log: Logger; errors: string[] } {
    const errors: string[] = [];
    const log = {
      error: (m: string) => errors.push(m),
      warn: () => undefined,
      info: () => undefined,
      debug: () => undefined,
    } as unknown as Logger;
    return { log, errors };
  }

  test("ghost without an editor asks for a file and sends nothing", async () => {
    const h = harness({ activeEditor: () => undefined });
    await createBriefCommands(h.deps).ghost();
    expect(h.calls).toEqual([]);
    expect(h.infos).toEqual(['Nimbus: Open a file to run "Who knew this code?".']);
  });

  test("ghost while disconnected reports it, opens nothing and logs no failure", async () => {
    const rec = recordingLog();
    const h = harness({ briefs: () => undefined, log: rec.log });
    await createBriefCommands(h.deps).ghost();
    expect(h.errors).toEqual(["Nimbus: not connected to the Gateway."]);
    expect(h.opened).toEqual([]);
    expect(rec.errors).toEqual([]);
  });

  test("ghost on success opens the rendered knowledge-holder brief", async () => {
    const h = harness();
    await createBriefCommands(h.deps).ghost();
    expect(h.opened).toEqual([
      {
        title: "Nimbus — Who knew this code?.md",
        content: "No teammate context found for `src/a.ts`.",
      },
    ]);
  });

  test("conflicts cancelled at the gate is silent, opens nothing and logs no failure", async () => {
    const rec = recordingLog();
    const h = harness({ log: rec.log }, new EgressCancelled());
    await createBriefCommands(h.deps).conflicts();
    expect(h.calls.map((c) => c.brief)).toEqual(["conflicts"]);
    expect(h.errors).toEqual([]);
    expect(h.opened).toEqual([]);
    expect(rec.errors).toEqual([]);
  });

  test("huddle cancelled at the gate is silent, opens nothing and logs no failure", async () => {
    const rec = recordingLog();
    const h = harness({ log: rec.log }, new EgressCancelled());
    await createBriefCommands(h.deps).huddle();
    expect(h.calls.map((c) => c.brief)).toEqual(["huddle"]);
    expect(h.errors).toEqual([]);
    expect(h.opened).toEqual([]);
    expect(rec.errors).toEqual([]);
  });

  test("why without an editor asks for a file and sends nothing", async () => {
    const h = harness({ activeEditor: () => undefined });
    await createBriefCommands(h.deps).why();
    expect(h.calls).toEqual([]);
    expect(h.infos).toEqual(['Nimbus: Open a file to run "Why is this here?".']);
  });

  test("janitor while disconnected reports it after the prompts and logs no failure", async () => {
    const rec = recordingLog();
    const h = harness({ briefs: () => undefined, log: rec.log }, undefined, ["svc/legacy", "30"]);
    await createBriefCommands(h.deps).janitor();
    expect(h.prompts).toHaveLength(2);
    expect(h.errors).toEqual(["Nimbus: not connected to the Gateway."]);
    expect(h.opened).toEqual([]);
    expect(rec.errors).toEqual([]);
  });

  test("huddle on success opens the rendered brief", async () => {
    const h = harness();
    await createBriefCommands(h.deps).huddle();
    expect(h.opened).toEqual([
      { title: "Nimbus — Team huddle.md", content: "Nothing to huddle about in this window." },
    ]);
  });
});

describe("retry", () => {
  // The parent design promises Retry "re-runs the command with the same
  // pre-resolved args, so nothing is re-prompted for". Prompting inside the
  // retry wrapper would make a user re-answer to retry a send they already
  // authorised.
  test("retrying a failed preflight re-sends without re-prompting", async () => {
    const h = harness({}, new Error("gateway down"), ["release-1.4", "billing"]);
    h.retryOnce = true;
    await createBriefCommands(h.deps).preflight();
    expect(h.prompts).toHaveLength(2);
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]?.params).toEqual({ ref: "release-1.4", namespace: "billing" });
  });

  test("retrying why answers about the line it originally resolved", async () => {
    let line = 6;
    const h = harness(
      {
        activeEditor: () => ({
          document: {
            getText: () => "",
            fileName: "/home/dev/proj/src/a.ts",
            languageId: "ts",
            uri: { scheme: "file" },
            lineAt: () => ({ text: "" }),
          },
          selection: {
            isEmpty: true,
            active: { line, character: 0 },
            start: { line, character: 0 },
            end: { line, character: 0 },
          },
        }),
      },
      new Error("gateway down"),
    );
    h.retryOnce = true;
    h.onFirstFailure = () => {
      line = 40;
    };
    await createBriefCommands(h.deps).why();
    expect(h.calls[1]?.params).toEqual({ ref: "src/a.ts", line: 7 });
  });
});
