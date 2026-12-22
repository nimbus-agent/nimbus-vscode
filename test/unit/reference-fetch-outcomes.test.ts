import { describe, expect, test } from "vitest";

import {
  createOpenReference,
  type OpenReferenceDeps,
  type ReferenceClient,
} from "../../src/reference-commands.js";

const URL = "https://github.com/o/r/pull/142";

/** Runs *Open Referenced Item* on a URL, chooses Fetch It Now, and returns what was said. */
async function fetchAnswering(answer: unknown): Promise<string> {
  const said: string[] = [];
  const client = {
    itemsResolveUrl: async () => ({
      found: false,
      reason: "not_indexed",
      service: null,
      fetchable: true,
    }),
    itemsResolveRef: async () => ({ found: false }),
    itemsFetch: async () => answer,
  } as unknown as ReferenceClient;
  const deps = {
    window: {
      showInformationMessage: async (msg: string) => {
        said.push(msg);
        return said.length === 1 ? "Fetch It Now" : undefined;
      },
      showWarningMessage: async () => undefined,
      showQuickPick: async () => undefined,
      withProgress: async (_o: unknown, task: () => Promise<unknown>) => task(),
    },
    activeEditor: () => ({
      document: { getText: () => URL, languageId: "markdown", uri: { scheme: "untitled" } },
      selection: { isEmpty: false },
    }),
    client: () => client,
    forgeFor: async () => undefined,
    openExternalUrl: async () => undefined,
    noteTransportFailure: () => undefined,
    log: { error() {}, warn() {}, info() {}, debug() {} },
  } as unknown as OpenReferenceDeps;
  await createOpenReference(deps)();
  return said[1] ?? "";
}

describe("Open Referenced Item: why a fetch found nothing", () => {
  test.each([
    [{ status: "not_found", reason: "no_credential" }, "no credential"],
    [{ status: "not_found", reason: "unauthorized" }, "refused Nimbus access"],
    [{ status: "not_found", reason: "absent" }, "has no such item"],
    [{ status: "not_found", reason: "unreachable" }, "couldn't reach the service"],
    [{ status: "not_found", reason: "upstream_error" }, "returned an error"],
    [{ status: "not_found", reason: "a-new-reason" }, "didn't return that item"],
    [{ status: "unsupported_url" }, "can't fetch that kind of link"],
    [{ status: "no_targeted_fetch", service: "jira" }, "The jira connector can't"],
    [{ status: "not_configured" }, "That service's connector isn't set up"],
    [{ status: "not_configured", service: "jira" }, "The jira connector isn't set up"],
    [{ status: "rate_limited" }, "rate-limiting"],
  ])("%o", async (answer, text) => {
    expect(await fetchAnswering(answer)).toContain(text);
  });
});
