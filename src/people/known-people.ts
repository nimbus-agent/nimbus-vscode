// Pure: the people the editor has met in this window (review rows, owners, you).
import type { OwnershipBrief } from "@nimbus-dev/client";
import { nameOr } from "../email-shaped.js";
import { plainLine } from "../markdown-text.js";
import { isSendablePersonId } from "./person-id.js";

export type KnownSource = "reviewer" | "owner" | "you";

export interface KnownPerson {
  readonly personId: string;
  readonly label: string;
  readonly from: KnownSource;
}

export interface KnownPeople {
  replace(
    from: KnownSource,
    people: ReadonlyArray<{ personId: string | null; name: string | null }>,
  ): void;
  list(): readonly KnownPerson[];
  clear(): void;
}

const ORDER: readonly KnownSource[] = ["reviewer", "owner", "you"];
/** What a reviewer with no usable name is called; the one place the words live. */
export const REVIEWER_FALLBACK = "a reviewer";
const FALLBACK: Readonly<Record<KnownSource, string>> = {
  reviewer: REVIEWER_FALLBACK,
  owner: "an owner",
  you: "you",
};
const MAX = 50;

/**
 * A person's name as one line of at most 80, or `fallback` when it is blank,
 * e-mail-shaped, or only invisible characters (which one line strips to "").
 */
export function personLabel(name: string | null, fallback: string): string {
  const shown = plainLine(nameOr(name, fallback), 80);
  return shown === "" ? fallback : shown;
}

/** A review author's name, or "a reviewer" ("A reviewer" when the name opens a sentence or line). */
export function reviewerLabel(name: string | null, sentenceStart = false): string {
  const fallback = sentenceStart
    ? REVIEWER_FALLBACK.charAt(0).toUpperCase() + REVIEWER_FALLBACK.slice(1)
    : REVIEWER_FALLBACK;
  return personLabel(name, fallback);
}

export function createKnownPeople(): KnownPeople {
  const bySource = new Map<KnownSource, KnownPerson[]>();
  return {
    replace(from, people) {
      const next: KnownPerson[] = [];
      for (const p of people) {
        if (p.personId === null || !isSendablePersonId(p.personId)) continue;
        next.push({
          personId: p.personId,
          label: personLabel(p.name, FALLBACK[from]),
          from,
        });
      }
      bySource.set(from, next);
    },
    list() {
      const seen = new Set<string>();
      const out: KnownPerson[] = [];
      for (const source of ORDER) {
        for (const p of bySource.get(source) ?? []) {
          if (seen.has(p.personId)) continue;
          seen.add(p.personId);
          out.push(p);
          if (out.length === MAX) return out;
        }
      }
      return out;
    },
    clear() {
      bySource.clear();
    },
  };
}

function viewOwners(view: unknown): Array<{ personId: string; name: string }> {
  if (typeof view !== "object" || view === null) return [];
  const owners: unknown = (view as { owners?: unknown }).owners;
  if (!Array.isArray(owners)) return [];
  const out: Array<{ personId: string; name: string }> = [];
  for (const o of owners as unknown[]) {
    if (typeof o !== "object" || o === null) continue;
    const { externalId, label, resolved } = o as Record<string, unknown>;
    if (resolved !== true || typeof externalId !== "string") continue;
    if (!isSendablePersonId(externalId)) continue;
    out.push({ personId: externalId, name: typeof label === "string" ? label : "" });
  }
  return out;
}

/** Owners of the target and its parent directory; never `service` or `codeowners`. */
export function ownershipPeople(b: OwnershipBrief): Array<{ personId: string; name: string }> {
  return [...viewOwners(b.target), ...viewOwners(b.parentDirectory)];
}
