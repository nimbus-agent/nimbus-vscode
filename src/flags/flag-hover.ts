import type { FlagDetail, FlagView } from "@nimbus-dev/client";
import type { CancellationLike } from "../briefs/peek-hover.js";
import { errMsg, type Logger } from "../logging.js";
import { escapeInline } from "../markdown-text.js";
import type { FlagsCache } from "./flags-cache.js";

/** The same second-stage settle the blame hover uses. */
export const FLAG_HOVER_SETTLE_MS = 150;
const DAY_MS = 86_400_000;

const WORD = /[A-Za-z0-9_\-.:]/;
const EDGE = /[-.:]/;

/** The identifier under `character`, widened over `-`, `.` and `:`, edge punctuation trimmed. */
export function widenWord(
  line: string,
  character: number,
): { word: string; start: number; end: number } | undefined {
  const at = line[character];
  if (at === undefined || !WORD.test(at)) return undefined;
  let start = character;
  let end = character + 1;
  while (start > 0 && WORD.test(line.charAt(start - 1))) start--;
  while (end < line.length && WORD.test(line.charAt(end))) end++;
  while (start < end && EDGE.test(line.charAt(start))) start++;
  while (end > start && EDGE.test(line.charAt(end - 1))) end--;
  if (character < start || character >= end) return undefined;
  return { word: line.slice(start, end), start, end };
}

function relative(deltaMs: number): string {
  if (deltaMs < 0) return "in the future";
  const days = Math.floor(deltaMs / DAY_MS);
  if (days < 1) return "today";
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  if (days < 365) {
    const m = Math.floor(days / 30);
    return `${m} month${m === 1 ? "" : "s"} ago`;
  }
  const y = Math.floor(days / 365);
  return `${y} year${y === 1 ? "" : "s"} ago`;
}

/** A flat record of string or boolean values, rendered per environment; anything else is undefined. */
function envStateParts(states: unknown): string[] | undefined {
  if (typeof states !== "object" || states === null || Array.isArray(states)) return undefined;
  const parts: string[] = [];
  for (const [env, v] of Object.entries(states)) {
    if (typeof v === "boolean") parts.push(`${escapeInline(env)}: ${v ? "on" : "off"}`);
    else if (typeof v === "string") parts.push(`${escapeInline(env)}: ${escapeInline(v)}`);
    else return undefined;
  }
  return parts.length === 0 ? undefined : parts;
}

/** Markdown for one flag. Every field is third-party data, so every field is escaped. */
export function renderFlag(
  view: FlagView,
  detail: FlagDetail | undefined,
  now: number,
  safeUrl: (u: string) => string | undefined,
): string {
  const title = escapeInline(view.title);
  const key = escapeInline(view.key);
  const provider = escapeInline(view.service);
  const lines = [title.length > 0 && title !== key ? `**${key}** — ${title}` : `**${key}**`];
  const rules = view.rules.map(escapeInline).filter((r) => r.length > 0);
  const verdict = escapeInline(view.verdict);
  const rulesSuffix = rules.length > 0 ? ` (${rules.join(", ")})` : "";
  lines.push(`Verdict: ${verdict}${rulesSuffix}`);
  const states = envStateParts(detail?.envStates);
  if (states !== undefined) lines.push(`Environments: ${states.join(" · ")}`);
  else if (view.environments.length > 0) {
    lines.push(`Environments: ${view.environments.map(escapeInline).join(", ")}`);
  }
  if (view.updatedAt !== null) lines.push(`Last changed: ${relative(now - view.updatedAt)}`);
  const safe = view.url === null ? undefined : safeUrl(view.url);
  if (safe !== undefined) lines.push(`[Open in ${provider}](${safe.replaceAll(")", "%29")})`);
  return lines.join("\n\n");
}

export interface FlagHoverDeps {
  /** nimbus.flags.showHover; read per hover. When false no work is done at all. */
  enabled(): boolean;
  /** Declared catalog service ids for the file's repository; may read the catalog. */
  servicesFor(absPath: string): Promise<readonly string[]>;
  flags: Pick<FlagsCache, "forServices">;
  show(key: string): Promise<{ flag: FlagDetail | null }>;
  safeUrl(u: string): string | undefined;
  settle(ms: number): Promise<void>;
  now(): number;
  log: Logger;
}

export interface FlagHover {
  /** Markdown (never trusted), or undefined for no hover. */
  provide(req: {
    absPath: string;
    lineText: string;
    character: number;
    docKey: string;
    token: CancellationLike;
  }): Promise<string | undefined>;
}

function segmentAtCursor(word: string, rel: number): string {
  let segment = word;
  for (const m of word.matchAll(/[^.:]+/g)) {
    const at = m.index ?? 0;
    if (rel >= at && rel < at + m[0].length) {
      segment = m[0];
    }
  }
  return segment;
}

export function createFlagHover(deps: FlagHoverDeps): FlagHover {
  const seqByDoc = new Map<string, number>();

  async function renderMatchedViews(
    views: readonly FlagView[],
    stale: () => boolean,
  ): Promise<string | undefined> {
    const [only] = views;
    if (views.length === 1 && only !== undefined) {
      let detail: FlagDetail | undefined;
      try {
        detail = (await deps.show(`${only.service}:${only.key}`)).flag ?? undefined;
      } catch (e) {
        deps.log.debug(`flag show failed: ${errMsg(e)}`);
      }
      if (stale()) return undefined;
      return renderFlag(detail ?? only, detail, deps.now(), deps.safeUrl);
    }
    return views.map((v) => renderFlag(v, undefined, deps.now(), deps.safeUrl)).join("\n\n---\n\n");
  }

  return {
    provide: async ({ absPath, lineText, character, docKey, token }) => {
      if (!deps.enabled()) return undefined;
      const w = widenWord(lineText, character);
      if (w === undefined) return undefined;
      const mine = (seqByDoc.get(docKey) ?? 0) + 1;
      seqByDoc.set(docKey, mine);
      const stale = (): boolean => token.isCancellationRequested || seqByDoc.get(docKey) !== mine;
      try {
        await deps.settle(FLAG_HOVER_SETTLE_MS);
        if (stale()) return undefined;
        const services = await deps.servicesFor(absPath);
        if (services.length === 0 || stale()) return undefined;
        const map = await deps.flags.forServices(services);
        if (stale() || map.size === 0) return undefined;
        // The whole word, then ONLY the `.`/`:`-separated segment under the cursor.
        const segment = segmentAtCursor(w.word, character - w.start);
        const views = map.get(w.word) ?? map.get(segment);
        if (views === undefined || views.length === 0) return undefined;
        return await renderMatchedViews(views, stale);
      } catch (e) {
        deps.log.debug(`flag hover failed: ${errMsg(e)}`);
        return undefined;
      }
    },
  };
}
