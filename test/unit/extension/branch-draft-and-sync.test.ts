// Drafting a reply or fix against a real checkout, and syncing the branch.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { env } from "vscode";
import { describeOutcome } from "../../../src/connectors/outcome.js";
import { cmd, teardown } from "./activation-fixture.js";
import { branchClient, ROOT, settle, watchBranch } from "./branch-wiring-fixture.js";
import type { ClientLike } from "./fake-gateway-client.js";
import { reviewClient, TWO } from "./review-walkthrough-fixture.js";

describe("Your branch wiring", () => {
  describe("the review walkthrough", () => {
    describe("edges of the wiring", () => {
      const logged = (f: ReturnType<typeof watchBranch>["f"]): string =>
        f.outputAppendLines.join("\n");

      describe("drafting against a real checkout", () => {
        const FILE = join(ROOT, "src", "a.ts");
        const seed = (): void => {
          mkdirSync(join(ROOT, "src"), { recursive: true });
          writeFileSync(FILE, "one\ntwo\nthree\nfour\n");
        };
        const unseed = (): void => rmSync(ROOT, { recursive: true, force: true });
        const withAgent = (reply: string): (() => Promise<ClientLike>) => {
          const base = reviewClient(TWO);
          return async () =>
            ({
              ...(await base()),
              agentInvoke: async () => ({ reply }),
            }) as unknown as ClientLike;
        };

        test("a commented file the editor cannot read is logged and drafted from the path", async () => {
          seed();
          try {
            const { f } = watchBranch({ client: withAgent("Thanks."), cfg: { logLevel: "debug" } });
            await settle();
            await cmd(f, "nimbus.branch.draftReply")("c1");
            expect(logged(f)).toContain("could not read a commented file");
          } finally {
            unseed();
          }
        });

        test("the draft goes to the injected opener; Copy and open copies it and reports a browser that would not open", async () => {
          seed();
          const open = vi.spyOn(env, "openExternal").mockRejectedValue(new Error("no browser"));
          const writeText = vi.spyOn(env.clipboard, "writeText");
          const opened: Array<{ fileName: string; content: string }> = [];
          try {
            const { f } = watchBranch({
              client: withAgent("Thanks — renamed."),
              infoMessageClicks: ["Copy and open on GitHub"],
              deps: {
                openUntitled: async (o) => {
                  opened.push(o);
                },
              },
            });
            (f.deps.workspace as { openTextDocument: unknown }).openTextDocument = async () => ({
              getText: () => "one\ntwo\nthree\nfour\n",
            });
            await settle();
            await cmd(f, "nimbus.branch.draftReply")("c1");
            expect(opened).toHaveLength(1);
            expect(opened[0]?.content).toBe("Thanks — renamed.");
            expect(writeText).toHaveBeenCalledWith("Thanks — renamed.");
            expect(open).toHaveBeenCalledTimes(1);
            expect(logged(f)).toContain("openExternal failed: no browser");
            expect(f.warnMessages).toContain(
              "Nimbus: the reply is on the clipboard, but GitHub could not be opened.",
            );
          } finally {
            open.mockRestore();
            writeText.mockRestore();
            unseed();
          }
        });
      });

      describe("Sync Branch Now", () => {
        function syncClient(
          over: Record<string, unknown>,
          state = { conclusion: "running", resolveCalls: 0 },
        ): () => Promise<ClientLike> {
          const base = branchClient(state);
          return async () => ({ ...(await base()), ...over }) as unknown as ClientLike;
        }

        test("a second press while one runs says so; unconfigured connectors are not synced; denial and failure read as in the Connectors view", async () => {
          let release: () => void = () => undefined;
          const gate = new Promise<void>((r) => {
            release = r;
          });
          const synced: string[] = [];
          const { f } = watchBranch({
            client: syncClient({
              connectorListStatus: async () => {
                await gate;
                return [
                  { serviceId: "github", healthState: "healthy" },
                  { serviceId: "github_actions", healthState: "not_configured" },
                ];
              },
              connectorStatus: async () => ({ status: "ok", lastSyncAt: 1 }),
              connectorSync: async (p: { serviceId: string }) => {
                synced.push(p.serviceId);
                if (p.serviceId === "github") throw new Error("consent denied by the owner");
                return { ok: false };
              },
            }),
          });
          await settle();
          const first = cmd(f, "nimbus.branch.syncNow")() as Promise<void>;
          await settle();
          await cmd(f, "nimbus.branch.syncNow")();
          expect(f.infoMessages).toContain("Nimbus: Sync Branch Now is already running.");
          release();
          await first;
          expect(synced.sort()).toEqual(["github", "github_actions"]);
          expect(f.infoMessages).toContain(
            describeOutcome("Syncing", "github", {
              kind: "denied",
              reason: "consent denied by the owner",
            }),
          );
          expect(f.errorMessages).toContain(
            describeOutcome("Syncing", "github_actions", {
              kind: "failed",
              message: "The Gateway did not apply the change.",
            }),
          );
        });

        test("with no run on the branch, the CI companion is synced only when it is configured", async () => {
          const synced: string[] = [];
          const noRun = (list: unknown[]) =>
            syncClient({
              itemsResolveRef: async (p: { type: string }) => {
                if (p.type === "ci_run") return { found: false };
                const match = {
                  id: "github:pr-1",
                  service: "github",
                  type: "pr",
                  title: "Add widgets",
                  url: "https://github.com/acme/widgets/pull/1",
                  modified_at: Date.now(),
                };
                return { found: true, match, candidates: [match] };
              },
              connectorListStatus: async () => list,
              connectorStatus: async () => ({ status: "ok", lastSyncAt: 1 }),
              connectorSync: async (p: { serviceId: string }) => {
                synced.push(p.serviceId);
                return { ok: false };
              },
            });
          const off = watchBranch({
            client: noRun([
              { serviceId: "github", healthState: "healthy" },
              { serviceId: "github_actions", healthState: "not_configured" },
            ]),
          });
          await settle();
          await cmd(off.f, "nimbus.branch.syncNow")();
          expect(synced).toEqual(["github"]);
          teardown(off.f);

          synced.length = 0;
          const on = watchBranch({
            client: noRun([
              { serviceId: "github", healthState: "healthy" },
              { serviceId: "github_actions", healthState: "healthy" },
            ]),
          });
          await settle();
          await cmd(on.f, "nimbus.branch.syncNow")();
          expect(synced.sort()).toEqual(["github", "github_actions"]);
          teardown(on.f);
        });

        test("a connector still syncing after the wait is named, and the branch is re-read when it finishes", async () => {
          const state = { conclusion: "running", resolveCalls: 0 };
          const { f } = watchBranch({
            client: syncClient(
              {
                connectorStatus: async () => ({ status: "syncing", lastSyncAt: 5 }),
                connectorSync: async () => ({ ok: true }),
              },
              state,
            ),
          });
          await settle();
          const before = state.resolveCalls;
          vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
          try {
            const run = cmd(f, "nimbus.branch.syncNow")() as Promise<void>;
            await vi.advanceTimersByTimeAsync(70_000);
            await run;
          } finally {
            vi.useRealTimers();
          }
          // Only the still-syncing line: a sync that started cleanly says nothing of its own.
          expect(f.infoMessages).toEqual([
            "github, github_actions still syncing — Your branch will update when it finishes",
          ]);
          expect(state.resolveCalls).toBeGreaterThan(before);
        }, 20_000);
      });
    });
  });
});
