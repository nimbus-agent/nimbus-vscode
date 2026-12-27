import type { WhyPeek } from "@nimbus-dev/client";

import { errMsg, type Logger } from "../logging.js";
import { escapeInline } from "../markdown-text.js";
import type { EditorTarget } from "./params.js";
import { renderPeek, whyLink } from "./peek.js";

// A second-stage guard on top of VS Code's own mouse-rest delay: it filters a
// cursor sweeping across a file. Below ~100ms it stops filtering anything;
// above ~250ms the hover feels broken.
export const HOVER_SETTLE_MS = 150;

/** The slice of vscode.CancellationToken this needs. */
export interface CancellationLike {
  readonly isCancellationRequested: boolean;
}

export interface PeekHoverDeps {
  /** Throws when disconnected; the controller declines rather than surfacing it. */
  peek(params: { ref: string; line: number }): Promise<WhyPeek>;
  /**
   * Absolute editor path → a ref safe both to send AND to embed in the hover's
   * command link. Applied ONCE here, deliberately: doing it inside `peek`
   * instead left the raw path in the rendered link, so clicking "Why? →" handed
   * the full machine path to nimbus.brief.why as pre-resolved args — which that
   * command trusts over the editor. Caught in live verification, not by tests.
   */
  relativise(ref: string): string;
  /** nimbus.briefs.showHoverBlame. Read per hover so a toggle takes effect at once. */
  enabled(): boolean;
  /**
   * True where another hover owns the line — the review walkthrough's card on
   * its active step. Given the RAW editor target (absolute path, zero-based
   * line), before relativising, so it compares like with like. No RPC is made.
   */
  suppressed?(target: EditorTarget): boolean;
  /**
   * The one-line service and owners for the file, from the catalog already held
   * in memory. Given the RAW absolute path, before relativising. Synchronous: it
   * must never make the hover wait on the Gateway. Its text is catalog data, so
   * it is rendered escaped, in its own part that is not trusted.
   */
  serviceLine?(absPath: string): string | undefined;
  /** Injected so tests do not wait in real time. */
  settle(ms: number): Promise<void>;
  now(): number;
  log: Logger;
}

/**
 * The hover's parts, in order. `link` is the extension's own command link; `facts`
 * and `service` quote other people and are already escaped.
 */
export interface PeekHoverContent {
  facts: string;
  link: string;
  service?: string;
}

export interface PeekHover {
  provide(req: {
    target: EditorTarget;
    /** Identifies the document, so hovers in different files do not supersede each other. */
    docKey: string;
    token: CancellationLike;
  }): Promise<PeekHoverContent | undefined>;
}

export function createPeekHover(deps: PeekHoverDeps): PeekHover {
  // One in-flight request per document. This is the ONLY backpressure available:
  // agentsWhyPeek takes a single argument — no options object, no timeout, no
  // abort signal — so a cancelled token cannot stop the round trip, it can only
  // stop a stale reply being rendered.
  const seqByDoc = new Map<string, number>();

  return {
    provide: async ({ target: raw, docKey, token }) => {
      if (!deps.enabled()) return undefined;
      if (deps.suppressed?.(raw) === true) return undefined;

      // One conversion, used for both the RPC and the rendered link, so the two
      // can never disagree about what path leaves this machine.
      const target: EditorTarget = { ref: deps.relativise(raw.ref), line: raw.line };

      const mine = (seqByDoc.get(docKey) ?? 0) + 1;
      seqByDoc.set(docKey, mine);

      await deps.settle(HOVER_SETTLE_MS);
      if (token.isCancellationRequested) return undefined;
      if (seqByDoc.get(docKey) !== mine) return undefined;

      let peek: WhyPeek;
      try {
        peek = await deps.peek({ ref: target.ref, line: target.line });
      } catch (e) {
        // Ambient surface: never surface an error the user did not ask for.
        deps.log.debug(`whyPeek hover failed: ${errMsg(e)}`);
        return undefined;
      }

      if (token.isCancellationRequested) return undefined;
      if (seqByDoc.get(docKey) !== mine) return undefined;
      const facts = renderPeek(peek, deps.now());
      if (facts === undefined) return undefined;
      let line: string | undefined;
      try {
        line = deps.serviceLine?.(raw.ref);
      } catch (e) {
        // The service line is an extra; its failure never costs the blame.
        deps.log.debug(`hover service line failed: ${errMsg(e)}`);
        line = undefined;
      }
      const content = { facts, link: whyLink(target) };
      return line === undefined ? content : { ...content, service: escapeInline(line) };
    },
  };
}
