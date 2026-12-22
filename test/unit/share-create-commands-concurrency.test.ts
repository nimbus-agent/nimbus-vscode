// Which request a share answers: its own only, once, and never late.

import { describe, expect, it, vi } from "vitest";
import { SHARE_TEXT } from "../../src/share/create-text.js";
import {
  confirmOpen,
  deferred,
  HASH,
  request,
  row,
  rpc,
  SENTINEL,
  setup,
  start,
} from "./helpers/share-create-harness.js";

describe("only its own request, once", () => {
  it("ignores a foreign request and a second match", async () => {
    const t = setup();
    const { run } = await start(t);
    t.emit(request({ sessionId: "other", requestId: "x" }));
    t.emit(request());
    t.emit(request({ requestId: "req2" }));
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Share");
    await vi.waitFor(() => expect(t.answers).toHaveLength(1));
    t.settle({ status: "ok", contentHash: HASH });
    await run;
    expect(t.confirms).toHaveLength(1);
    expect(t.answers).toEqual([{ requestId: "req1", approved: true }]);
  });
});

describe("no late approval", () => {
  it("the create settles while the modal is open: Share sends nothing", async () => {
    const t = setup();
    const run = t.cmds.shareSession(row);
    await vi.waitFor(() => expect(t.creates).toHaveLength(1));
    t.emit(request());
    await confirmOpen(t);
    t.settle({ status: "rejected" });
    await new Promise((r) => setTimeout(r, 5));
    t.confirms[0]?.d.resolve("Share");
    await run;
    expect(t.answers).toEqual([]);
  });

  it("the client changes while the modal is open: Share sends nothing", async () => {
    const t = setup();
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.replaceClient({ ...t.client });
    t.confirms[0]?.d.resolve("Share");
    await new Promise((r) => setTimeout(r, 5));
    t.settle({ status: "rejected" });
    await run;
    expect(t.answers).toEqual([]);
  });

  it("settled while the preview tab opens: no prompt, no answer", async () => {
    const t = setup();
    const gate = deferred<void>();
    t.deps.open = async () => gate.promise;
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Show full preview");
    await new Promise((r) => setTimeout(r, 5));
    t.settle({ status: "rejected" });
    await new Promise((r) => setTimeout(r, 5));
    gate.resolve();
    await run;
    expect(t.prompts).toEqual([]);
    expect(t.answers).toEqual([]);
  });

  it("a client change while the preview tab opens: no prompt, no answer", async () => {
    const t = setup();
    const gate = deferred<void>();
    t.deps.open = async () => gate.promise;
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Show full preview");
    await new Promise((r) => setTimeout(r, 5));
    t.replaceClient({ ...t.client });
    gate.resolve();
    await new Promise((r) => setTimeout(r, 5));
    t.settle({ status: "rejected" });
    await run;
    expect(t.prompts).toEqual([]);
    expect(t.answers).toEqual([]);
  });

  it("settled while the prompt is open: Share sends nothing", async () => {
    const t = setup();
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Show full preview");
    await vi.waitFor(() => expect(t.prompts).toHaveLength(1));
    t.settle({ status: "rejected" });
    await new Promise((r) => setTimeout(r, 5));
    t.prompts[0]?.d.resolve("Share");
    await run;
    expect(t.answers).toEqual([]);
  });

  it("the client changes while the prompt is open: Share sends nothing", async () => {
    const t = setup();
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Show full preview");
    await vi.waitFor(() => expect(t.prompts).toHaveLength(1));
    t.replaceClient({ ...t.client });
    t.prompts[0]?.d.resolve("Share");
    await new Promise((r) => setTimeout(r, 5));
    t.settle({ status: "rejected" });
    await run;
    expect(t.answers).toEqual([]);
  });
});

describe("one share at a time", () => {
  it("a second share while one waits says busy and calls nothing", async () => {
    const t = setup();
    const { run } = await start(t);
    await t.cmds.shareSession(row);
    expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.busy]);
    expect(t.creates).toHaveLength(1);
    t.settle({ status: "rejected" });
    await run;
  });

  it("is released only after the create settles and the modal closes", async () => {
    const t = setup();
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.settle({ status: "rejected" });
    await new Promise((r) => setTimeout(r, 5));
    t.messages.length = 0;
    await t.cmds.shareSession(row);
    expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.busy]);
    t.confirms[0]?.d.resolve(undefined);
    await run;
    t.resetCreate();
    const second = t.cmds.shareSession(row);
    await vi.waitFor(() => expect(t.creates).toHaveLength(2));
    t.settle({ status: "rejected" });
    await second;
  });

  it("is released after a throw", async () => {
    const t = setup();
    const { run } = await start(t);
    t.fail(rpc(-32000, SENTINEL));
    await run;
    t.resetCreate();
    const second = t.cmds.shareSession(row);
    await vi.waitFor(() => expect(t.creates).toHaveLength(2));
    t.settle({ status: "rejected" });
    await second;
  });

  it("is released on a cancel before send (escape at the kind pick)", async () => {
    const t = setup({ picks: [undefined, "Transcript", "Save to a file…", "Never"] });
    await t.cmds.shareSession(row);
    expect(t.creates).toHaveLength(0);
    const { run } = await start(t);
    t.settle({ status: "rejected" });
    await run;
  });
});
