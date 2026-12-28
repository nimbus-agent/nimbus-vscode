/** Resolves after one macrotask, so that work already queued has run. */
export const nextTurn = () => new Promise((r) => setTimeout(r, 0));
