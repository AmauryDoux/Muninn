// Lists and steps: pure helpers, no I/O. Shared by the Worker and the app.
import { fold } from "./search";

export type ListKind = "shopping" | "packing" | "todo" | "other";
export const MAX_ENTRY = 200;
export const MAX_ENTRIES_PER_ADD = 50;
export const MAX_ENTRIES_PER_LIST = 500;

/**
 * What the user typed into one entry box, as entries: one per line or comma ("eggs, milk, bread"). Not split on "and",
 * which would break "mac and cheese". Duplicates (ignoring case) and empty pieces dropped.
 */
export function splitEntries(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[\n,;]+/)) {
    const t = raw.replace(/^\s*[-*•]\s*/, "").replace(/\s+/g, " ").trim().slice(0, MAX_ENTRY);
    const k = fold(t);
    if (!t || !k || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= MAX_ENTRIES_PER_ADD) break;
  }
  return out;
}

/** A sensible kind from the list's name, for its icon and for where errands look. */
export function guessKind(name: string): ListKind {
  const n = fold(name);
  if (/\b(grocer|shop|store|costco|target|walmart|market|supermarket|pharmacy|buy)/.test(n)) return "shopping";
  if (/\b(pack|trip|travel|vacation|holiday|camping|suitcase)/.test(n)) return "packing";
  if (/\b(todo|to do|tasks|chores)\b/.test(n)) return "todo";
  return "other";
}

/**
 * The list a spoken name means: exact (ignoring case and "list"), then one whose name starts with it or the other
 * way round ("grocery" finds "Groceries"). Null when none, or when two match equally (the caller then asks).
 */
export function matchList<T extends { name: string }>(lists: T[], said: string): T | null {
  const key = (s: string) => fold(s).replace(/\b(the|my|list)\b/g, " ").replace(/\s+/g, " ").trim();
  const want = key(said);
  if (!want) return null;
  const exact = lists.filter((l) => key(l.name) === want);
  if (exact.length === 1) return exact[0];
  const stem = (s: string) => s.replace(/ies$/, "y").replace(/s$/, "");
  const close = lists.filter((l) => {
    const k = key(l.name);
    return stem(k) === stem(want) || k.startsWith(want) || want.startsWith(k);
  });
  return close.length === 1 ? close[0] : null;
}

/** Entries already on the list (open ones) are not added twice. */
export function newEntries(existingOpen: string[], adding: string[]): string[] {
  const have = new Set(existingOpen.map((x) => fold(x)));
  return adding.filter((x) => !have.has(fold(x)));
}
