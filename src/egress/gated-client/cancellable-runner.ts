// A progress runner whose caller can stop waiting without stopping what was sent.

export type CancellableRunner = <R>(
  title: string,
  body: (cancelled: () => boolean) => Promise<R>,
) => Promise<R | "cancelled">;

/**
 * A {@link CancellableRunner} over a progress runner that hands the body a
 * cancellation token: a cancel resolves `"cancelled"` at once, the body's later
 * settlement is ignored, and the listener is disposed either way.
 */
export function cancellableRunnerFrom(
  runWithToken: <R>(
    title: string,
    body: (token: { onCancellationRequested(cb: () => void): { dispose(): void } }) => Promise<R>,
  ) => Promise<R>,
): CancellableRunner {
  return <R>(title: string, body: (cancelled: () => boolean) => Promise<R>) =>
    runWithToken<R | "cancelled">(
      title,
      (token) =>
        new Promise<R | "cancelled">((resolve, reject) => {
          let done = false;
          const sub = token.onCancellationRequested(() => {
            if (done) return;
            done = true;
            sub.dispose();
            resolve("cancelled");
          });
          body(() => done).then(
            (v) => {
              if (done) return;
              done = true;
              sub.dispose();
              resolve(v);
            },
            (e: unknown) => {
              if (done) return;
              done = true;
              sub.dispose();
              reject(e);
            },
          );
        }),
    );
}
