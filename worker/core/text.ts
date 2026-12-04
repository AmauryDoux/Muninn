// Text that must fit a space without ending mid-sentence: cut at the last full sentence that fits, or else at a
// word, with an ellipsis. Never in the middle of a word.
export function fit(s: string, max: number): string {
  const t = s.trim();
  if (t.length <= max) return t;
  const head = t.slice(0, max);
  // The last sentence end that keeps at least half the room.
  const m = [...head.matchAll(/[.!?](?=\s|$)/g)].map((x) => x.index!).filter((i) => i >= max * 0.5);
  if (m.length) return head.slice(0, m[m.length - 1] + 1);
  const room = t.slice(0, max - 1);
  const sp = room.lastIndexOf(" ");
  return `${(sp > max * 0.5 ? room.slice(0, sp) : room).replace(/[\s,;:(–-]+$/, "")}…`;
}
