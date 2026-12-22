// Shared by every virtual-document opener (those in src/activation/ and the review
// thread documents in src/branch/real-branch.ts): the instance count must be
// one map for the whole extension, or two modules could hand out the same
// scheme. Pure: it imports nothing.
//
// A virtual scheme resolves through ONE content provider, but each opener
// instance holds its OWN document map — so two instances registering the same
// scheme do not co-operate: one shadows the other, and every document the
// shadowed opener stored resolves to "" and its tab opens SILENTLY EMPTY.
// activate() builds two read-only openers (the shared one, and the pre-flight
// preview's smaller-bounded one), which is exactly that collision — found in a
// real window, where the workflow run report came up blank once any "Show full
// text" had registered the preview's opener. Worse than blank was possible:
// both maps key on a bare per-instance sequence number, so a collision could
// serve one surface's text under another surface's tab.
//
// So an instance never assumes it is the only one: the first keeps the base
// scheme (the common case, and the one users see), and each later instance
// takes a suffixed one.
const schemeInstances = new Map<string, number>();
export function uniqueScheme(base: string): string {
  const n = (schemeInstances.get(base) ?? 0) + 1;
  schemeInstances.set(base, n);
  return n === 1 ? base : `${base}-${n}`;
}
