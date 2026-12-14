// Search as you type: plain word matching, done by code. No model call, so it is instant and free.

/** Lower case, accents removed, punctuation to spaces. */
export function fold(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The words of a query, folded; one-letter words dropped unless they are all there is. */
export function queryWords(q: string): string[] {
  const words = fold(q).split(" ").filter(Boolean);
  const long = words.filter((w) => w.length > 1);
  return (long.length ? long : words).slice(0, 8);
}

/**
 * How well a text matches: every query word must start a word of the text (so "den" finds "dentist", "lego" finds
 * "Lego"). 0 means no match. Matches in the first field (the title) count more, and a whole-word match more than a prefix.
 */
export function matchScore(words: string[], fields: (string | null | undefined)[]): number {
  if (!words.length) return 0;
  const folded = fields.map((f) => (f ? ` ${fold(f)}` : ""));
  let score = 0;
  for (const w of words) {
    let best = 0;
    folded.forEach((f, i) => {
      if (!f) return;
      const weight = i === 0 ? 3 : 1;
      if (f.includes(` ${w} `) || f.endsWith(` ${w}`)) best = Math.max(best, 2 * weight);
      else if (f.includes(` ${w}`)) best = Math.max(best, weight);
    });
    if (!best) return 0;
    score += best;
  }
  return score;
}
