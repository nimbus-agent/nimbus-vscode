import type { HitlRequest } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import {
  createHitlRouter,
  type HitlDecision,
  type HitlRouterDeps,
} from "../../src/hitl/hitl-router.js";

function makeDeps(opts: { chatVisibleAndFocused: boolean; alwaysModal?: boolean }): HitlRouterDeps {
  return {
    chatPanelVisibleAndFocused: () => opts.chatVisibleAndFocused,
    streamRegistered: (sid) => sid === "active-stream",
    settle: vi.fn(async () => undefined),
    showInline: vi.fn(async () => "approve" as const),
    showToast: vi.fn(async () => "approve" as const),
    showModal: vi.fn(async () => "approve" as const),
    askTyped: vi.fn(async () => undefined as string | undefined),
    openDetails: vi.fn(async () => undefined),
    alreadyAnswered: vi.fn(),
    sendResponse: vi.fn(async () => undefined),
    onCountChange: vi.fn(),
    alwaysModal: () => opts.alwaysModal ?? false,
  };
}

const REQ: HitlRequest = { requestId: "req-1", prompt: "Approve action?" };

describe("HitlRouter", () => {
  test("routes inline when stream-tagged AND chat is visible+focused", async () => {
    const deps = makeDeps({ chatVisibleAndFocused: true });
    const router = createHitlRouter(deps);
    await router.handle({ ...REQ, streamId: "active-stream" });
    expect(deps.showInline).toHaveBeenCalled();
    expect(deps.showToast).not.toHaveBeenCalled();
    expect(deps.showModal).not.toHaveBeenCalled();
  });

  test("a stream registered while the request settles is still asked inline, once", async () => {
    let registered = false;
    const deps = makeDeps({ chatVisibleAndFocused: true });
    deps.streamRegistered = () => registered;
    deps.settle = async () => {
      registered = true;
    };
    const router = createHitlRouter(deps);
    const asked = router.handle({ ...REQ, streamId: "late" });
    expect(router.snapshot()).toHaveLength(1);
    await asked;
    expect(deps.showInline).toHaveBeenCalledTimes(1);
    expect(deps.showToast).not.toHaveBeenCalled();
  });

  test("another surface's stream is asked in a notification", async () => {
    const deps = makeDeps({ chatVisibleAndFocused: true });
    await createHitlRouter(deps).handle({ ...REQ, streamId: "participant-stream" });
    expect(deps.showToast).toHaveBeenCalledTimes(1);
    expect(deps.showInline).not.toHaveBeenCalled();
  });

  test("waits for nothing when no stream is named, or when the text must be typed", async () => {
    const deps = makeDeps({ chatVisibleAndFocused: true });
    const router = createHitlRouter(deps);
    await router.handle({ ...REQ });
    await router.handle({
      requestId: "t",
      prompt: "p",
      streamId: "active-stream",
      confirmText: "x",
    });
    expect(deps.settle).not.toHaveBeenCalled();
    expect(deps.askTyped).toHaveBeenCalledTimes(1);
    expect(deps.showInline).not.toHaveBeenCalled();
  });

  test("routes toast for background HITL by default", async () => {
    const deps = makeDeps({ chatVisibleAndFocused: false });
    const router = createHitlRouter(deps);
    await router.handle({ ...REQ });
    expect(deps.showToast).toHaveBeenCalled();
    expect(deps.showModal).not.toHaveBeenCalled();
  });

  test("routes modal when nimbus.hitlAlwaysModal is true", async () => {
    const deps = makeDeps({ chatVisibleAndFocused: false, alwaysModal: true });
    const router = createHitlRouter(deps);
    await router.handle({ ...REQ });
    expect(deps.showModal).toHaveBeenCalled();
    expect(deps.showToast).not.toHaveBeenCalled();
  });

  test("dedupes duplicate requestIds", async () => {
    const deps = makeDeps({ chatVisibleAndFocused: false });
    const router = createHitlRouter(deps);
    await Promise.all([router.handle({ ...REQ }), router.handle({ ...REQ })]);
    expect(deps.showToast).toHaveBeenCalledTimes(1);
  });

  test("emits count changes (+1 on enqueue, -1 on response)", async () => {
    const deps = makeDeps({ chatVisibleAndFocused: false });
    const router = createHitlRouter(deps);
    await router.handle({ ...REQ });
    expect(deps.onCountChange).toHaveBeenCalled();
    const counts = (
      deps.onCountChange as unknown as { mock: { calls: [number][] } }
    ).mock.calls.map(([n]) => n);
    expect(counts).toEqual(expect.arrayContaining([1, 0]));
  });

  test("snapshot returns currently-pending requests", async () => {
    const deps: HitlRouterDeps = {
      ...makeDeps({ chatVisibleAndFocused: false }),
      showToast: vi.fn((): Promise<HitlDecision | undefined> => new Promise(() => undefined)),
    };
    const router = createHitlRouter(deps);
    void router.handle({ requestId: "r-pending", prompt: "p" });
    await new Promise((r) => setTimeout(r, 5));
    expect(router.snapshot().map((r) => r.requestId)).toContain("r-pending");
  });

  describe("a question nobody has answered yet", () => {
    const waiting = (): Promise<undefined> => new Promise(() => undefined);

    test("closing it answers nothing and keeps it waiting", async () => {
      const deps = makeDeps({ chatVisibleAndFocused: false });
      vi.mocked(deps.showToast).mockResolvedValueOnce(undefined);
      const router = createHitlRouter(deps);
      await router.handle(REQ);
      expect(deps.sendResponse).not.toHaveBeenCalled();
      expect(router.snapshot()).toEqual([REQ]);
      expect(deps.onCountChange).toHaveBeenLastCalledWith(1);
    });

    test("is asked again as a dialog, and only the first answer is sent", async () => {
      const deps = makeDeps({ chatVisibleAndFocused: false });
      let answerToast: (d: HitlDecision) => void = () => undefined;
      vi.mocked(deps.showToast).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerToast = resolve;
          }),
      );
      vi.mocked(deps.showModal).mockResolvedValueOnce("reject");
      const router = createHitlRouter(deps);
      const asked = router.handle(REQ);
      expect(await router.askPending()).toBe(true);
      answerToast("approve");
      await asked;
      expect(vi.mocked(deps.sendResponse).mock.calls).toEqual([["req-1", "reject"]]);
      expect(deps.alreadyAnswered).toHaveBeenCalledTimes(1);
      expect(router.snapshot()).toEqual([]);
      expect(await router.askPending()).toBe(false);
    });

    test("one dialog at a time, for the question that has waited longest", async () => {
      const deps = makeDeps({ chatVisibleAndFocused: false });
      vi.mocked(deps.showToast).mockImplementation(waiting);
      vi.mocked(deps.showModal).mockImplementation(waiting);
      const router = createHitlRouter(deps);
      void router.handle({ ...REQ, requestId: "a" });
      void router.handle({ ...REQ, requestId: "b" });
      void router.askPending();
      void router.askPending();
      expect(vi.mocked(deps.showModal).mock.calls.map(([r]) => r.requestId)).toEqual(["a"]);
    });

    test("its details open, and it is asked again beside them", async () => {
      const deps = makeDeps({ chatVisibleAndFocused: false });
      vi.mocked(deps.showToast).mockResolvedValueOnce("details").mockResolvedValueOnce("approve");
      await createHitlRouter(deps).handle(REQ);
      expect(deps.openDetails).toHaveBeenCalledWith(REQ);
      expect(vi.mocked(deps.sendResponse).mock.calls).toEqual([["req-1", "approve"]]);
    });

    test("is not asked again when it was answered while its details opened", async () => {
      const deps = makeDeps({ chatVisibleAndFocused: false });
      vi.mocked(deps.showToast).mockResolvedValueOnce("details");
      vi.mocked(deps.showModal).mockResolvedValueOnce("reject");
      const router = createHitlRouter(deps);
      vi.mocked(deps.openDetails).mockImplementationOnce(async () => {
        await router.askPending();
      });
      await router.handle(REQ);
      expect(deps.showToast).toHaveBeenCalledTimes(1);
      expect(vi.mocked(deps.sendResponse).mock.calls).toEqual([["req-1", "reject"]]);
      expect(deps.alreadyAnswered).not.toHaveBeenCalled();
    });

    test("details asked for in the dialog are followed by a notification, not a dialog over them", async () => {
      const deps = makeDeps({ chatVisibleAndFocused: false, alwaysModal: true });
      vi.mocked(deps.showModal).mockResolvedValueOnce("details");
      await createHitlRouter(deps).handle(REQ);
      expect(deps.showModal).toHaveBeenCalledTimes(1);
      expect(deps.showToast).toHaveBeenCalledTimes(1);
      expect(deps.sendResponse).toHaveBeenCalledWith("req-1", "approve");
    });

    test("stops counting when the Gateway has given up on it, but a late answer is still sent", async () => {
      vi.useFakeTimers();
      try {
        const deps = makeDeps({ chatVisibleAndFocused: false });
        let answer: (d: HitlDecision) => void = () => undefined;
        vi.mocked(deps.showToast).mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              answer = resolve;
            }),
        );
        const router = createHitlRouter(deps);
        const asked = router.handle(REQ);
        vi.advanceTimersByTime(119_000);
        expect(router.snapshot()).toHaveLength(1);
        vi.advanceTimersByTime(1_000);
        expect(router.snapshot()).toHaveLength(0);
        expect(deps.onCountChange).toHaveBeenLastCalledWith(0);
        answer("approve");
        await asked;
        // The Gateway decides whether it was too late.
        expect(deps.sendResponse).toHaveBeenCalledWith("req-1", "approve");
      } finally {
        vi.useRealTimers();
      }
    });

    test("one in the chat panel or an input box is not asked a second time", async () => {
      const deps = makeDeps({ chatVisibleAndFocused: true });
      vi.mocked(deps.showInline).mockImplementation(waiting);
      vi.mocked(deps.askTyped).mockImplementation(waiting);
      const router = createHitlRouter(deps);
      void router.handle({ ...REQ, requestId: "a", streamId: "active-stream" });
      void router.handle({ ...REQ, requestId: "b", confirmText: "x" });
      await new Promise((r) => setTimeout(r, 0));
      expect(await router.askPending()).toBe(false);
      expect(deps.showModal).not.toHaveBeenCalled();
    });
  });

  describe("type-to-confirm", () => {
    const CONFIRM: HitlRequest = { ...REQ, confirmText: "github/merge org/repo#7" };

    test("uses the input box only, whatever the surface preference, and never a button surface", async () => {
      for (const alwaysModal of [false, true]) {
        const deps = makeDeps({ chatVisibleAndFocused: true, alwaysModal });
        vi.mocked(deps.askTyped).mockResolvedValueOnce("github/merge org/repo#7");
        await createHitlRouter(deps).handle({ ...CONFIRM, streamId: "active-stream" });
        expect(deps.askTyped).toHaveBeenCalledTimes(1);
        expect(deps.showInline).not.toHaveBeenCalled();
        expect(deps.showToast).not.toHaveBeenCalled();
        expect(deps.showModal).not.toHaveBeenCalled();
      }
    });

    test("sends the typed text unchanged, even when it does not match", async () => {
      const deps = makeDeps({ chatVisibleAndFocused: false });
      vi.mocked(deps.askTyped).mockResolvedValueOnce(" Github/Merge ");
      await createHitlRouter(deps).handle(CONFIRM);
      expect(deps.sendResponse).toHaveBeenCalledWith("req-1", "approve", " Github/Merge ");
    });

    test("a dismissed box rejects", async () => {
      const deps = makeDeps({ chatVisibleAndFocused: false });
      await createHitlRouter(deps).handle(CONFIRM);
      expect(deps.sendResponse).toHaveBeenCalledWith("req-1", "reject");
    });

    test("two typed requests are asked one at a time, and the second does not reject the first", async () => {
      const deps = makeDeps({ chatVisibleAndFocused: false });
      const open: string[] = [];
      const answers = new Map<string, (typed: string | undefined) => void>();
      vi.mocked(deps.askTyped).mockImplementation(
        (req) =>
          new Promise<string | undefined>((resolve) => {
            open.push(req.requestId);
            answers.set(req.requestId, resolve);
          }),
      );
      const router = createHitlRouter(deps);
      const first = router.handle({ ...CONFIRM, requestId: "a" });
      const second = router.handle({ ...CONFIRM, requestId: "b" });
      await Promise.resolve();
      await Promise.resolve();
      // Only the first box is open: VS Code would have replaced it with the second.
      expect(open).toEqual(["a"]);
      expect(deps.sendResponse).not.toHaveBeenCalled();
      answers.get("a")?.("typed-a");
      await first;
      expect(open).toEqual(["a", "b"]);
      answers.get("b")?.(undefined);
      await second;
      expect(vi.mocked(deps.sendResponse).mock.calls).toEqual([
        ["a", "approve", "typed-a"],
        ["b", "reject"],
      ]);
    });

    test("a typed prompt that fails does not block the next one", async () => {
      const deps = makeDeps({ chatVisibleAndFocused: false });
      vi.mocked(deps.askTyped)
        .mockRejectedValueOnce(new Error("window closed"))
        .mockResolvedValueOnce("typed-b");
      const router = createHitlRouter(deps);
      await expect(router.handle({ ...CONFIRM, requestId: "a" })).rejects.toThrow("window closed");
      await router.handle({ ...CONFIRM, requestId: "b" });
      expect(deps.sendResponse).toHaveBeenCalledWith("b", "approve", "typed-b");
    });

    test("an ordinary request never opens the input box", async () => {
      const deps = makeDeps({ chatVisibleAndFocused: false });
      await createHitlRouter(deps).handle(REQ);
      expect(deps.askTyped).not.toHaveBeenCalled();
    });
  });
});
